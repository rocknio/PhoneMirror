package server

import (
	"context"
	"crypto/rand"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"sort"
	"strings"
	"sync"

	"github.com/gorilla/websocket"
	"github.com/phonemirror/core/internal/adb"
	"github.com/phonemirror/core/internal/clipboard"
	"github.com/phonemirror/core/internal/errs"
	"github.com/phonemirror/core/internal/mdns"
	"github.com/phonemirror/core/internal/scrcpy"
	"github.com/phonemirror/core/internal/transfer"
)

const (
	CoreVersion     = "0.1.0"
	ProtocolVersion = 1
)

// Options configures AppServer dependencies.
type Options struct {
	AuthToken     string
	ScrcpyJarPath string
	ScrcpyVersion string
	ADBClient     *adb.Client
	Tracker       *adb.Tracker
	Discovery     *mdns.Discovery
	OnShutdown    func()
	SessionFactory func(
		id string,
		dev adb.Device,
		cfg scrcpy.SessionConfig,
		clipCoord *clipboard.Coordinator,
		cbs scrcpy.SessionCallbacks,
	) *scrcpy.Session
}

// AppServer exposes the authenticated localhost HTTP control API and WebSocket data planes.
type AppServer struct {
	authToken      string
	scrcpyJarPath  string
	scrcpyVersion  string
	adbClient      *adb.Client
	tracker        *adb.Tracker
	discovery      *mdns.Discovery
	clipCoord      *clipboard.Coordinator
	transferMgr    *transfer.Manager
	qrMgr          *qrPairManager
	mediaCache     *mediaCache
	controlHub     *ControlHub
	upgrader       websocket.Upgrader
	onShutdown     func()
	sessionFactory func(id string, dev adb.Device, cfg scrcpy.SessionConfig, clipCoord *clipboard.Coordinator, cbs scrcpy.SessionCallbacks) *scrcpy.Session

	mu              sync.RWMutex
	sessions        map[string]*scrcpy.Session
	serialToSession map[string]string
	startingSerials map[string]*inFlightStart

	mux *http.ServeMux
}

type inFlightStart struct {
	done chan struct{}
	resp CreateSessionResponse
	err  error
}

// NewAppServer wires all core modules into a single localhost HTTP/WS handler.
func NewAppServer(opts Options) *AppServer {
	s := &AppServer{
		authToken:       opts.AuthToken,
		scrcpyJarPath:   opts.ScrcpyJarPath,
		scrcpyVersion:   opts.ScrcpyVersion,
		adbClient:       opts.ADBClient,
		tracker:         opts.Tracker,
		discovery:       opts.Discovery,
		qrMgr:           &qrPairManager{},
		mediaCache:      newMediaCache(),
		controlHub:      NewControlHub(),
		onShutdown:      opts.OnShutdown,
		sessionFactory:  opts.SessionFactory,
		sessions:        make(map[string]*scrcpy.Session),
		serialToSession: make(map[string]string),
		startingSerials: make(map[string]*inFlightStart),
		upgrader: websocket.Upgrader{
			ReadBufferSize:  64 * 1024,
			WriteBufferSize: 256 * 1024,
			CheckOrigin:     checkWSOrigin,
		},
	}

	s.clipCoord = clipboard.NewCoordinator(func(evt clipboard.HostUpdateEvent) {
		s.controlHub.Broadcast(ControlEvent{
			Type:      "device_clipboard_changed",
			SessionID: evt.SessionID,
			Serial:    evt.Serial,
			Text:      evt.Text,
			Hash:      evt.Hash,
		})
	})

	s.transferMgr = transfer.NewManager(opts.ADBClient, func(task transfer.Task) {
		cp := task
		s.controlHub.Broadcast(ControlEvent{
			Type: "transfer_progress",
			Task: &cp,
		})
	})

	if s.tracker != nil {
		s.tracker.Subscribe(func(devices []adb.Device) {
			s.controlHub.Broadcast(ControlEvent{
				Type:       "devices_updated",
				Connected:  devices,
				Discovered: s.filterDiscovered(),
			})
		})
	}
	if s.discovery != nil {
		s.discovery.Subscribe(func(_ []mdns.DiscoveredDevice) {
			var connected []adb.Device
			if s.tracker != nil {
				connected = s.tracker.Devices()
			}
			s.controlHub.Broadcast(ControlEvent{
				Type:       "devices_updated",
				Connected:  connected,
				Discovered: s.filterDiscovered(),
			})
		})
	}

	s.mux = http.NewServeMux()
	s.registerRoutes()
	return s
}

func (s *AppServer) registerRoutes() {
	// Control REST API (all guarded by Bearer token middleware)
	s.mux.Handle("GET /api/v1/health", s.requireAuth(http.HandlerFunc(s.handleHealth)))
	s.mux.Handle("POST /api/v1/shutdown", s.requireAuth(http.HandlerFunc(s.handleShutdown)))
	s.mux.Handle("GET /api/v1/adb/status", s.requireAuth(http.HandlerFunc(s.handleAdbStatus)))
	s.mux.Handle("POST /api/v1/adb/config", s.requireAuth(http.HandlerFunc(s.handleAdbConfig)))
	s.mux.Handle("GET /api/v1/devices", s.requireAuth(http.HandlerFunc(s.handleDevices)))
	s.mux.Handle("POST /api/v1/devices/{serial}/wireless/enable", s.requireAuth(http.HandlerFunc(s.handleEnableWireless)))
	s.mux.Handle("POST /api/v1/wireless/connect", s.requireAuth(http.HandlerFunc(s.handleWirelessConnect)))
	s.mux.Handle("POST /api/v1/wireless/disconnect", s.requireAuth(http.HandlerFunc(s.handleWirelessDisconnect)))
	s.mux.Handle("POST /api/v1/wireless/pair", s.requireAuth(http.HandlerFunc(s.handleWirelessPair)))
	s.mux.Handle("POST /api/v1/wireless/qr-pair", s.requireAuth(http.HandlerFunc(s.handleStartQRPair)))
	s.mux.Handle("GET /api/v1/wireless/qr-pair/{id}", s.requireAuth(http.HandlerFunc(s.handleGetQRPairStatus)))
	s.mux.Handle("DELETE /api/v1/wireless/qr-pair/{id}", s.requireAuth(http.HandlerFunc(s.handleCancelQRPair)))
	s.mux.Handle("POST /api/v1/sessions", s.requireAuth(http.HandlerFunc(s.handleCreateSession)))
	s.mux.Handle("GET /api/v1/sessions", s.requireAuth(http.HandlerFunc(s.handleListSessions)))
	s.mux.Handle("PATCH /api/v1/sessions/{id}", s.requireAuth(http.HandlerFunc(s.handlePatchSession)))
	s.mux.Handle("POST /api/v1/sessions/{id}/reconnect", s.requireAuth(http.HandlerFunc(s.handleReconnectSession)))
	s.mux.Handle("DELETE /api/v1/sessions/{id}", s.requireAuth(http.HandlerFunc(s.handleDeleteSession)))
	s.mux.Handle("POST /api/v1/devices/{serial}/push", s.requireAuth(http.HandlerFunc(s.handlePushFiles)))
	s.mux.Handle("POST /api/v1/devices/{serial}/pull", s.requireAuth(http.HandlerFunc(s.handlePullFiles)))
	s.mux.Handle("GET /api/v1/devices/{serial}/files", s.requireAuth(http.HandlerFunc(s.handleListFiles)))
	s.mux.Handle("POST /api/v1/devices/{serial}/files/mkdir", s.requireAuth(http.HandlerFunc(s.handleMakeDir)))
	s.mux.Handle("POST /api/v1/devices/{serial}/files/delete", s.requireAuth(http.HandlerFunc(s.handleDeleteFiles)))
	s.mux.Handle("GET /api/v1/devices/{serial}/media", s.requireAuth(http.HandlerFunc(s.handleListMedia)))
	s.mux.HandleFunc("GET /api/v1/devices/{serial}/media/content", s.handleMediaContent)
	s.mux.Handle("GET /api/v1/devices/{serial}/apps", s.requireAuth(http.HandlerFunc(s.handleListApps)))
	s.mux.Handle("GET /api/v1/devices/{serial}/encoders", s.requireAuth(http.HandlerFunc(s.handleListEncoders)))
	s.mux.Handle("POST /api/v1/devices/{serial}/install-apk", s.requireAuth(http.HandlerFunc(s.handleInstallAPK)))
	s.mux.Handle("DELETE /api/v1/transfers/{taskId}", s.requireAuth(http.HandlerFunc(s.handleCancelTransfer)))
	s.mux.Handle("GET /api/v1/devices/{serial}/screenshot", s.requireAuth(http.HandlerFunc(s.handleScreenshot)))
	s.mux.Handle("POST /api/v1/clipboard/host-update", s.requireAuth(http.HandlerFunc(s.handleHostClipboardUpdate)))

	// WebSocket endpoints
	s.mux.HandleFunc("GET /ws/control", s.handleControlWS)
	s.mux.HandleFunc("GET /ws/session/{id}/stream", s.handleSessionStreamWS)
}

// ServeHTTP implements http.Handler.
func (s *AppServer) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	s.mux.ServeHTTP(w, r)
}

// CloseAllSessions gracefully shuts down every active mirror session (restoring phone display power).
func (s *AppServer) CloseAllSessions() {
	s.mu.Lock()
	list := make([]*scrcpy.Session, 0, len(s.sessions))
	for _, sess := range s.sessions {
		list = append(list, sess)
	}
	s.sessions = make(map[string]*scrcpy.Session)
	s.serialToSession = make(map[string]string)
	s.mu.Unlock()

	var wg sync.WaitGroup
	for _, sess := range list {
		wg.Add(1)
		go func(curr *scrcpy.Session) {
			defer wg.Done()
			curr.Close()
		}(sess)
	}
	wg.Wait()
}

func (s *AppServer) requireAuth(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		auth := r.Header.Get("Authorization")
		const prefix = "Bearer "
		if !strings.HasPrefix(auth, prefix) || !s.validToken(strings.TrimPrefix(auth, prefix)) {
			writeError(w, http.StatusUnauthorized, errs.CodeUnauthorized, "invalid or missing bearer token", nil)
			return
		}
		next.ServeHTTP(w, r)
	})
}

func (s *AppServer) authenticateWS(r *http.Request) bool {
	if !checkWSOrigin(r) {
		return false
	}
	if auth := r.Header.Get("Authorization"); strings.HasPrefix(auth, "Bearer ") {
		if s.validToken(strings.TrimPrefix(auth, "Bearer ")) {
			return true
		}
	}
	if qTok := r.URL.Query().Get("token"); qTok != "" && s.validToken(qTok) {
		return true
	}
	return false
}

func (s *AppServer) validToken(candidate string) bool {
	if s.authToken == "" || candidate == "" {
		return false
	}
	return subtle.ConstantTimeCompare([]byte(s.authToken), []byte(candidate)) == 1
}

func (s *AppServer) handleHealth(w http.ResponseWriter, r *http.Request) {
	st := s.adbClient.Status(r.Context())
	writeOK(w, HealthData{
		Version:         CoreVersion,
		ProtocolVersion: ProtocolVersion,
		AdbConnected:    st.Connected,
		AdbSource:       st.Source,
		AdbVersion:      st.Version,
		AdbPort:         st.Port,
	})
}

func (s *AppServer) handleShutdown(w http.ResponseWriter, r *http.Request) {
	s.cancelActiveQRPair()
	s.CloseAllSessions()
	s.mediaCache.Close()
	writeOK(w, map[string]any{"shuttingDown": true})
	// Flush HTTP 200 response before signaling server shutdown so client does not observe premature EOF.
	_ = http.NewResponseController(w).Flush()
	if s.onShutdown != nil {
		go s.onShutdown()
	}
}

func (s *AppServer) handleAdbStatus(w http.ResponseWriter, r *http.Request) {
	writeOK(w, s.adbClient.Status(r.Context()))
}

func (s *AppServer) handleAdbConfig(w http.ResponseWriter, r *http.Request) {
	var req AdbConfigRequest
	if err := decodeJSONBody(r, &req); err != nil {
		writeAppError(w, err)
		return
	}
	s.adbClient.SetCustomPath(req.CustomPath)
	st, err := s.adbClient.EnsureDaemon(r.Context())
	if err != nil {
		writeAppError(w, err)
		return
	}
	writeOK(w, st)
}

func (s *AppServer) handleDevices(w http.ResponseWriter, r *http.Request) {
	var connected []adb.Device
	if s.tracker != nil {
		connected = s.tracker.Devices()
	}
	writeOK(w, DevicesData{
		Connected:  connected,
		Discovered: s.filterDiscovered(),
	})
}

func (s *AppServer) filterDiscovered() []mdns.DiscoveredDevice {
	if s.discovery == nil {
		return nil
	}
	all := s.discovery.Devices()
	if s.tracker == nil {
		return all
	}
	connectedAddr := make(map[string]struct{})
	connectedKeys := make(map[string]struct{})
	connectedIPs := make(map[string]struct{})
	for _, dev := range s.tracker.RawDevices() {
		connectedAddr[dev.Serial] = struct{}{}
		if dev.DeviceKey != "" && dev.State == "device" {
			connectedKeys[strings.ToLower(dev.DeviceKey)] = struct{}{}
		}
		if dev.IPAddress != "" && dev.State == "device" {
			connectedIPs[dev.IPAddress] = struct{}{}
		}
	}
	filtered := make([]mdns.DiscoveredDevice, 0, len(all))
	for _, d := range all {
		if _, already := connectedAddr[d.Address]; already {
			continue
		}
		// Skip LAN mDNS endpoints that belong to a phone already connected via USB or Wi-Fi.
		if d.ServiceType == "connect" {
			if _, ipConnected := connectedIPs[d.IP]; ipConnected {
				continue
			}
			lowerInst := strings.ToLower(d.InstanceName)
			matchedKey := false
			for k := range connectedKeys {
				if len(k) >= 6 && strings.Contains(lowerInst, k) {
					matchedKey = true
					break
				}
			}
			if matchedKey {
				continue
			}
		}
		filtered = append(filtered, d)
	}
	return filtered
}

func (s *AppServer) handleEnableWireless(w http.ResponseWriter, r *http.Request) {
	serial, err := url.PathUnescape(r.PathValue("serial"))
	if err != nil || strings.TrimSpace(serial) == "" {
		writeError(w, http.StatusBadRequest, errs.CodeInvalidRequest, "invalid device serial", nil)
		return
	}
	res, err := s.adbClient.EnableWireless(r.Context(), serial, 5555)
	if err != nil {
		writeAppError(w, err)
		return
	}
	writeOK(w, res)
}

func (s *AppServer) handleWirelessConnect(w http.ResponseWriter, r *http.Request) {
	var req WirelessAddressRequest
	if err := decodeJSONBody(r, &req); err != nil {
		writeAppError(w, err)
		return
	}
	serial, err := s.adbClient.ConnectWireless(r.Context(), req.Address)
	if err != nil {
		writeAppError(w, err)
		return
	}
	writeOK(w, map[string]string{"serial": serial})
}

func (s *AppServer) handleWirelessDisconnect(w http.ResponseWriter, r *http.Request) {
	var req WirelessAddressRequest
	if err := decodeJSONBody(r, &req); err != nil {
		writeAppError(w, err)
		return
	}
	if err := s.adbClient.DisconnectWireless(r.Context(), req.Address); err != nil {
		writeAppError(w, err)
		return
	}
	writeOK(w, map[string]bool{"disconnected": true})
}

func (s *AppServer) handleWirelessPair(w http.ResponseWriter, r *http.Request) {
	var req WirelessPairRequest
	if err := decodeJSONBody(r, &req); err != nil {
		writeAppError(w, err)
		return
	}
	res, err := s.adbClient.PairWireless(r.Context(), req.PairAddress, req.Code, req.ConnectAddress)
	if err != nil {
		writeAppError(w, err)
		return
	}
	writeOK(w, map[string]string{"address": res})
}

func (s *AppServer) handleCreateSession(w http.ResponseWriter, r *http.Request) {
	var req scrcpy.SessionConfig
	if err := decodeJSONBody(r, &req); err != nil {
		writeAppError(w, err)
		return
	}
	if strings.TrimSpace(req.Serial) == "" {
		writeError(w, http.StatusBadRequest, errs.CodeInvalidRequest, "serial is required", nil)
		return
	}

	// Composite session key: main mirror uses serial alone; independent Android app virtual-display
	// windows use serial + "::app::" + startApp so multiple app windows can run alongside the main mirror!
	sessionKey := req.Serial
	if strings.TrimSpace(req.NewDisplaySpec) != "" || strings.TrimSpace(req.StartApp) != "" {
		sessionKey = req.Serial + "::app::" + strings.TrimPrefix(strings.TrimSpace(req.StartApp), "+")
	}

	// Atomically check for existing active session OR join an in-flight start for the same sessionKey (prevents TOCTOU race).
	s.mu.Lock()
	if existingID, exists := s.serialToSession[sessionKey]; exists {
		if existing, ok := s.sessions[existingID]; ok {
			sum := existing.Summary()
			if sum.State != scrcpy.StateClosed && sum.State != scrcpy.StateError {
				dev, _ := s.lookupDevice(req.Serial)
				s.mu.Unlock()
				writeOK(w, CreateSessionResponse{
					SessionID: existingID,
					WSPath:    fmt.Sprintf("/ws/session/%s/stream", existingID),
					Device:    dev,
					Session:   sum,
				})
				return
			}
		}
	}
	if inflight, busy := s.startingSerials[sessionKey]; busy {
		s.mu.Unlock()
		select {
		case <-inflight.done:
			if inflight.err != nil {
				writeAppError(w, inflight.err)
				return
			}
			writeOK(w, inflight.resp)
			return
		case <-r.Context().Done():
			writeAppError(w, r.Context().Err())
			return
		}
	}
	inflight := &inFlightStart{done: make(chan struct{})}
	s.startingSerials[sessionKey] = inflight
	s.mu.Unlock()

	var finalResp CreateSessionResponse
	var finalErr error
	defer func() {
		inflight.resp = finalResp
		inflight.err = finalErr
		s.mu.Lock()
		delete(s.startingSerials, sessionKey)
		s.mu.Unlock()
		close(inflight.done)
	}()

	dev, ok := s.lookupDevice(req.Serial)
	if !ok {
		dev = adb.Device{
			Serial:         req.Serial,
			DeviceKey:      req.Serial,
			State:          "device",
			ConnectionType: "usb",
			Vendor:         "generic",
			Supported:      true,
			AudioSupported: true,
		}
	}

	sessionID := newSessionID()
	cbs := scrcpy.SessionCallbacks{
		OnStateChanged: func(id, serial string, state scrcpy.SessionState, reason string) {
			s.controlHub.Broadcast(ControlEvent{
				Type:      "session_state_changed",
				SessionID: id,
				Serial:    serial,
				State:     state,
				Reason:    reason,
			})
			if state == scrcpy.StateClosed {
				s.removeSessionMapping(id, sessionKey)
			}
		},
		OnWarning: func(id, code, vendor, message string) {
			s.controlHub.Broadcast(ControlEvent{
				Type:      "session_warning",
				SessionID: id,
				Code:      code,
				Vendor:    vendor,
				Message:   message,
			})
		},
	}

	var sess *scrcpy.Session
	if s.sessionFactory != nil {
		sess = s.sessionFactory(sessionID, dev, req, s.clipCoord, cbs)
	} else {
		sess = scrcpy.NewSession(sessionID, dev, req, s.scrcpyJarPath, s.scrcpyVersion, s.adbClient, s.clipCoord, cbs)
	}

	if err := sess.Start(r.Context()); err != nil {
		finalErr = err
		writeAppError(w, err)
		return
	}

	s.mu.Lock()
	s.sessions[sessionID] = sess
	s.serialToSession[sessionKey] = sessionID
	s.mu.Unlock()

	finalResp = CreateSessionResponse{
		SessionID: sessionID,
		WSPath:    fmt.Sprintf("/ws/session/%s/stream", sessionID),
		Device:    dev,
		Session:   sess.Summary(),
	}
	writeOK(w, finalResp)
}

func (s *AppServer) handleListSessions(w http.ResponseWriter, r *http.Request) {
	s.mu.RLock()
	out := make([]scrcpy.SessionSummary, 0, len(s.sessions))
	for _, sess := range s.sessions {
		out = append(out, sess.Summary())
	}
	s.mu.RUnlock()
	sort.Slice(out, func(i, j int) bool {
		return out[i].SessionID < out[j].SessionID
	})
	writeOK(w, out)
}

func (s *AppServer) handlePatchSession(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	sess, ok := s.getSession(id)
	if !ok {
		writeError(w, http.StatusNotFound, errs.CodeNotFound, "session not found", nil)
		return
	}
	var patch scrcpy.SessionPatch
	if err := decodeJSONBody(r, &patch); err != nil {
		writeAppError(w, err)
		return
	}
	if err := sess.Patch(patch); err != nil {
		writeAppError(w, err)
		return
	}
	writeOK(w, sess.Summary())
}

func (s *AppServer) handleReconnectSession(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	sess, ok := s.getSession(id)
	if !ok {
		writeError(w, http.StatusNotFound, errs.CodeNotFound, "session not found", nil)
		return
	}
	sess.TriggerReconnect()
	writeOK(w, sess.Summary())
}

func (s *AppServer) handleDeleteSession(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	sess, ok := s.getSession(id)
	if !ok {
		writeError(w, http.StatusNotFound, errs.CodeNotFound, "session not found", nil)
		return
	}
	s.removeSessionByID(id)
	sess.Close()
	writeOK(w, map[string]bool{"closed": true})
}

func (s *AppServer) handleMakeDir(w http.ResponseWriter, r *http.Request) {
	serial, err := url.PathUnescape(r.PathValue("serial"))
	if err != nil || strings.TrimSpace(serial) == "" {
		writeError(w, http.StatusBadRequest, errs.CodeInvalidRequest, "invalid device serial", nil)
		return
	}
	var req MakeDirRequest
	if err := decodeJSONBody(r, &req); err != nil {
		writeAppError(w, err)
		return
	}
	if err := s.adbClient.MakeDir(r.Context(), serial, req.Path); err != nil {
		writeAppError(w, err)
		return
	}
	writeOK(w, map[string]bool{"created": true})
}

func (s *AppServer) handleDeleteFiles(w http.ResponseWriter, r *http.Request) {
	serial, err := url.PathUnescape(r.PathValue("serial"))
	if err != nil || strings.TrimSpace(serial) == "" {
		writeError(w, http.StatusBadRequest, errs.CodeInvalidRequest, "invalid device serial", nil)
		return
	}
	var req DeleteFilesRequest
	if err := decodeJSONBody(r, &req); err != nil {
		writeAppError(w, err)
		return
	}
	if err := s.adbClient.DeletePaths(r.Context(), serial, req.Paths); err != nil {
		writeAppError(w, err)
		return
	}
	writeOK(w, map[string]bool{"deleted": true})
}

func (s *AppServer) handleListApps(w http.ResponseWriter, r *http.Request) {
	serial, err := url.PathUnescape(r.PathValue("serial"))
	if err != nil || strings.TrimSpace(serial) == "" {
		writeError(w, http.StatusBadRequest, errs.CodeInvalidRequest, "invalid device serial", nil)
		return
	}
	apps, err := scrcpy.ListInstalledApps(r.Context(), s.adbClient, serial, s.scrcpyJarPath, s.scrcpyVersion)
	if err != nil {
		writeAppError(w, err)
		return
	}
	if apps == nil {
		apps = []scrcpy.InstalledApp{}
	}
	writeOK(w, map[string]any{"apps": apps})
}

func (s *AppServer) handleListEncoders(w http.ResponseWriter, r *http.Request) {
	serial, err := url.PathUnescape(r.PathValue("serial"))
	if err != nil || strings.TrimSpace(serial) == "" {
		writeError(w, http.StatusBadRequest, errs.CodeInvalidRequest, "invalid device serial", nil)
		return
	}
	encoders, err := scrcpy.ListVideoEncoders(r.Context(), s.adbClient, serial, s.scrcpyJarPath, s.scrcpyVersion)
	if err != nil {
		writeAppError(w, err)
		return
	}
	if encoders == nil {
		encoders = []scrcpy.DeviceEncoder{}
	}
	writeOK(w, map[string]any{"encoders": encoders})
}

func (s *AppServer) handlePushFiles(w http.ResponseWriter, r *http.Request) {
	serial, err := url.PathUnescape(r.PathValue("serial"))
	if err != nil || strings.TrimSpace(serial) == "" {
		writeError(w, http.StatusBadRequest, errs.CodeInvalidRequest, "invalid device serial", nil)
		return
	}
	var req PushFilesRequest
	if err := decodeJSONBody(r, &req); err != nil {
		writeAppError(w, err)
		return
	}
	task, err := s.transferMgr.StartFilePush(context.Background(), serial, req.Paths, req.TargetDir)
	if err != nil {
		writeAppError(w, err)
		return
	}
	writeOK(w, map[string]any{"taskId": task.TaskID, "task": task})
}

func (s *AppServer) handleListFiles(w http.ResponseWriter, r *http.Request) {
	serial, err := url.PathUnescape(r.PathValue("serial"))
	if err != nil || strings.TrimSpace(serial) == "" {
		writeError(w, http.StatusBadRequest, errs.CodeInvalidRequest, "invalid device serial", nil)
		return
	}
	dir := strings.TrimSpace(r.URL.Query().Get("path"))
	if dir == "" {
		dir = "/sdcard/Download"
	}
	entries, err := s.adbClient.ListDir(r.Context(), serial, dir)
	if err != nil {
		writeAppError(w, err)
		return
	}
	if entries == nil {
		entries = []adb.RemoteFileEntry{}
	}
	writeOK(w, DeviceFilesData{
		Path:    dir,
		Entries: entries,
	})
}

func (s *AppServer) handlePullFiles(w http.ResponseWriter, r *http.Request) {
	serial, err := url.PathUnescape(r.PathValue("serial"))
	if err != nil || strings.TrimSpace(serial) == "" {
		writeError(w, http.StatusBadRequest, errs.CodeInvalidRequest, "invalid device serial", nil)
		return
	}
	var req PullFilesRequest
	if err := decodeJSONBody(r, &req); err != nil {
		writeAppError(w, err)
		return
	}
	task, err := s.transferMgr.StartFilePull(context.Background(), serial, req.RemotePaths, req.LocalTargetDir)
	if err != nil {
		writeAppError(w, err)
		return
	}
	writeOK(w, map[string]any{"taskId": task.TaskID, "task": task})
}

func (s *AppServer) handleInstallAPK(w http.ResponseWriter, r *http.Request) {
	serial, err := url.PathUnescape(r.PathValue("serial"))
	if err != nil || strings.TrimSpace(serial) == "" {
		writeError(w, http.StatusBadRequest, errs.CodeInvalidRequest, "invalid device serial", nil)
		return
	}
	var req InstallAPKRequest
	if err := decodeJSONBody(r, &req); err != nil {
		writeAppError(w, err)
		return
	}
	task, err := s.transferMgr.StartAPKInstall(context.Background(), serial, req.APKPath)
	if err != nil {
		writeAppError(w, err)
		return
	}
	writeOK(w, map[string]any{"taskId": task.TaskID, "task": task})
}

func (s *AppServer) handleCancelTransfer(w http.ResponseWriter, r *http.Request) {
	taskID := r.PathValue("taskId")
	if err := s.transferMgr.Cancel(taskID); err != nil {
		writeAppError(w, err)
		return
	}
	writeOK(w, map[string]bool{"canceled": true})
}

func (s *AppServer) handleScreenshot(w http.ResponseWriter, r *http.Request) {
	serial, err := url.PathUnescape(r.PathValue("serial"))
	if err != nil || strings.TrimSpace(serial) == "" {
		writeError(w, http.StatusBadRequest, errs.CodeInvalidRequest, "invalid device serial", nil)
		return
	}
	pngData, err := s.adbClient.Screenshot(r.Context(), serial)
	if err != nil {
		writeAppError(w, err)
		return
	}
	w.Header().Set("Content-Type", "image/png")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(pngData)
}

func (s *AppServer) handleHostClipboardUpdate(w http.ResponseWriter, r *http.Request) {
	var req HostClipboardUpdateRequest
	if err := decodeJSONBody(r, &req); err != nil {
		writeAppError(w, err)
		return
	}
	safeText := scrcpy.TruncateUTF8Bytes(req.Text, scrcpy.MaxClipboardTextBytes)
	truncated := len(safeText) < len(req.Text)
	hashToUse := req.Hash
	if truncated {
		hashToUse = "" // recompute hash on bounded text so echo deduplication matches what device receives
	}

	seq, hash, ok := s.clipCoord.PrepareHostSyncWithForce(safeText, hashToUse, req.Force)
	if !ok {
		writeOK(w, map[string]any{"synced": 0, "deduplicated": true, "hash": hash})
		return
	}

	s.mu.RLock()
	targets := make([]*scrcpy.Session, 0, len(s.sessions))
	if req.TargetSessionID != "" {
		if sess, exists := s.sessions[req.TargetSessionID]; exists {
			targets = append(targets, sess)
		}
	} else {
		for _, sess := range s.sessions {
			targets = append(targets, sess)
		}
	}
	s.mu.RUnlock()

	synced := 0
	for _, sess := range targets {
		if !s.clipCoord.IsSessionSyncEnabled(sess.ID()) {
			continue
		}
		if err := sess.SendHostClipboard(seq, safeText); err == nil {
			synced++
		}
	}
	writeOK(w, map[string]any{"synced": synced, "sequence": seq, "hash": hash, "truncated": truncated})
}

func (s *AppServer) getSession(id string) (*scrcpy.Session, bool) {
	s.mu.RLock()
	sess, ok := s.sessions[id]
	s.mu.RUnlock()
	return sess, ok
}

func (s *AppServer) removeSessionMapping(id, sessionKey string) {
	s.mu.Lock()
	delete(s.sessions, id)
	if cur, ok := s.serialToSession[sessionKey]; ok && cur == id {
		delete(s.serialToSession, sessionKey)
	}
	s.mu.Unlock()
}

func (s *AppServer) removeSessionByID(id string) {
	s.mu.Lock()
	delete(s.sessions, id)
	for k, v := range s.serialToSession {
		if v == id {
			delete(s.serialToSession, k)
		}
	}
	s.mu.Unlock()
}

func (s *AppServer) lookupDevice(serial string) (adb.Device, bool) {
	if s.tracker == nil {
		return adb.Device{}, false
	}
	return s.tracker.Get(serial)
}

func decodeJSONBody(r *http.Request, dst any) error {
	defer r.Body.Close()
	dec := json.NewDecoder(http.MaxBytesReader(nil, r.Body, 2*1024*1024))
	if err := dec.Decode(dst); err != nil {
		return errs.Wrap(errs.CodeInvalidRequest, http.StatusBadRequest, "invalid JSON request body", err)
	}
	return nil
}

func writeOK(w http.ResponseWriter, data any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(http.StatusOK)
	_ = json.NewEncoder(w).Encode(APIResponse{OK: true, Data: data})
}

func writeError(w http.ResponseWriter, status int, code, msg string, details map[string]any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(APIResponse{
		OK: false,
		Error: &ErrorBody{
			Code:    code,
			Message: msg,
			Details: details,
		},
	})
}

func writeAppError(w http.ResponseWriter, err error) {
	var ae *errs.AppError
	if errors.As(err, &ae) {
		status := ae.HTTPStatus
		if status == 0 {
			status = http.StatusInternalServerError
		}
		writeError(w, status, ae.Code, ae.Message, ae.Details)
		return
	}
	writeError(w, http.StatusInternalServerError, errs.CodeInternal, err.Error(), nil)
}

func newSessionID() string {
	var b [8]byte
	_, _ = rand.Read(b[:])
	return "sess_" + hex.EncodeToString(b[:])
}
