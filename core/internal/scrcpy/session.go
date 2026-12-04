package scrcpy

import (
	"context"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
	"sync"
	"sync/atomic"
	"time"
	"unicode/utf8"

	"github.com/phonemirror/core/internal/adb"
	"github.com/phonemirror/core/internal/clipboard"
	"github.com/phonemirror/core/internal/errs"
)

// SessionState enumerates the lifecycle states from detailed-design.md Section 7.1.
type SessionState string

const (
	StateIdle                   SessionState = "IDLE"
	StateStarting               SessionState = "STARTING"
	StateStreaming              SessionState = "STREAMING"
	StateReconnecting           SessionState = "RECONNECTING"
	StateDisconnectedWaitManual SessionState = "DISCONNECTED_WAIT_MANUAL"
	StateClosing                SessionState = "CLOSING"
	StateClosed                 SessionState = "CLOSED"
	StateError                  SessionState = "ERROR"
)

// Data-plane binary frame opcodes (detailed-design.md Section 3.3).
const (
	FrameVideoConfig  byte = 0x01
	FrameVideoData    byte = 0x02
	FrameAudioConfig  byte = 0x03
	FrameAudioData    byte = 0x04
	FrameSessionStats byte = 0x05
	FrameSessionAlert byte = 0x06
	FramePong         byte = 0x07

	CmdTouchEvent    byte = 0x10
	CmdScrollEvent   byte = 0x11
	CmdKeyEvent      byte = 0x12
	CmdTextIMECommit byte = 0x13
	CmdAction        byte = 0x14
	CmdUHIDReport    byte = 0x15
	CmdPing          byte = 0x16
)

// Action command sub-codes for CmdAction (0x14).
const (
	ActionBack           byte = 1
	ActionHome           byte = 2
	ActionAppSwitch      byte = 3
	ActionVolUp          byte = 4
	ActionVolDown        byte = 5
	ActionPower          byte = 6
	ActionRotate         byte = 7
	ActionScreenOff      byte = 8
	ActionExpandNotif    byte = 9
	ActionPastePreflight byte = 10
	ActionResetVideo     byte = 11
)

// SessionConfig represents requested mirror parameters for a device session.
type SessionConfig struct {
	Serial         string `json:"serial"`
	Preset         string `json:"preset"`
	MaxSize        int    `json:"maxSize"`
	MaxFps         int    `json:"maxFps"`
	VideoBitRate   int    `json:"videoBitRate"`
	VideoCodec     string `json:"videoCodec"` // "h264" or "h265"
	VideoEncoder   string `json:"videoEncoder,omitempty"`
	AudioEnabled   bool   `json:"audioEnabled"`
	AudioRoute     string `json:"audioRoute,omitempty"` // "pc" | "device" | "both"
	ScreenOff      bool   `json:"screenOff"`
	StayAwake      bool   `json:"stayAwake"`
	ClipboardSync  bool   `json:"clipboardSync"`
	InputMode      string `json:"inputMode"` // "hybrid" or "uhid"
	DisplayID      int    `json:"displayId,omitempty"`
	NewDisplaySpec string `json:"newDisplaySpec,omitempty"`
	StartApp       string `json:"startApp,omitempty"`
	AppName        string `json:"appName,omitempty"`
}

// SessionPatch holds runtime mutable fields for PATCH /api/v1/sessions/{id}.
type SessionPatch struct {
	ScreenOff     *bool   `json:"screenOff,omitempty"`
	StayAwake     *bool   `json:"stayAwake,omitempty"`
	ClipboardSync *bool   `json:"clipboardSync,omitempty"`
	InputMode     *string `json:"inputMode,omitempty"`
}

// SessionSummary is returned by control APIs.
type SessionSummary struct {
	SessionID            string       `json:"sessionId"`
	Serial               string       `json:"serial"`
	DeviceKey            string       `json:"deviceKey"`
	State                SessionState `json:"state"`
	VideoCodec           string       `json:"videoCodec"`
	Width                uint32       `json:"width"`
	Height               uint32       `json:"height"`
	AudioActive          bool         `json:"audioActive"`
	AudioRoute           string       `json:"audioRoute"`
	ScreenOff            bool         `json:"screenOff"`
	StayAwake            bool         `json:"stayAwake"`
	ClipboardSync        bool         `json:"clipboardSync"`
	InputMode            string       `json:"inputMode"`
	AppPackage           string       `json:"appPackage,omitempty"`
	AppName              string       `json:"appName,omitempty"`
	ReconnectAttempt     int          `json:"reconnectAttempt"`
	PendingRestartFields []string     `json:"pendingRestartFields,omitempty"`
}

// SessionCallbacks bridges session lifecycle & alert events to the control plane.
type SessionCallbacks struct {
	OnStateChanged func(sessionID, serial string, state SessionState, reason string)
	OnWarning      func(sessionID, code, vendor, message string)
}

// OutboundFrame is a pre-encoded data-plane binary frame sent to subscribed WebSocket clients.
type OutboundFrame struct {
	Type  byte
	IsKey bool
	Data  []byte
}

// StreamSubscriber represents one connected Mirror Renderer data-plane WebSocket.
type StreamSubscriber struct {
	VideoCh      chan OutboundFrame
	AudioCh      chan []byte
	ControlCh    chan []byte
	needKeyframe atomic.Bool
}

// LauncherFunc abstracts scrcpy-server startup for testability.
type LauncherFunc func(ctx context.Context, opts LaunchOptions, onLog func(string)) (*RunningServer, error)

// Session manages one mirrored Android device, its streams, reconnect loop, and screen-restore guarantees.
type Session struct {
	id         string
	device     adb.Device
	cfg        SessionConfig
	jarPath    string
	serverVer  string
	adbClient  *adb.Client
	clipCoord  *clipboard.Coordinator
	callbacks  SessionCallbacks
	launcherFn LauncherFunc

	mu                   sync.RWMutex
	state                SessionState
	running              *RunningServer
	ctrlWriteMu          sync.Mutex
	screenOffActive      bool
	everTurnedOff        bool
	uhidActive           bool
	audioActive          bool
	activeCodec          string
	videoWidth           uint32
	videoHeight          uint32
	codecString          string
	lastVideoConfig      []byte // raw Annex-B config packet
	lastConfigFrame      []byte // encoded FrameVideoConfig WS message
	lastAudioConfig      []byte // encoded FrameAudioConfig WS message
	gopCache             []OutboundFrame
	gopBytes             int
	lastVideoResetAt     time.Time
	stayAwakeAtLaunch    bool
	reconnectAttempt     int
	romWarned            bool
	subscribers          map[*StreamSubscriber]struct{}

	// Telemetry counters updated by streaming loops
	frameCount atomic.Uint64
	byteCount  atomic.Uint64

	ctx           context.Context
	cancel        context.CancelFunc
	reconnectNow  chan struct{}
	done          chan struct{}
	closeOnce     sync.Once
	backoffDelays []time.Duration
	maxReconnect  time.Duration
}

// NewSession constructs a Session instance (call Start to launch).
func NewSession(
	id string,
	device adb.Device,
	cfg SessionConfig,
	jarPath, serverVer string,
	adbClient *adb.Client,
	clipCoord *clipboard.Coordinator,
	callbacks SessionCallbacks,
) *Session {
	applyPresetDefaults(&cfg)
	// Normalize audioRoute ("pc" | "device" | "both") and reconcile with AudioEnabled + Android SDK capabilities.
	switch cfg.AudioRoute {
	case "device":
		cfg.AudioEnabled = false
	case "both":
		cfg.AudioEnabled = true
	case "pc":
		cfg.AudioEnabled = true
	default:
		if cfg.AudioEnabled {
			cfg.AudioRoute = "pc"
		} else {
			cfg.AudioRoute = "device"
		}
	}
	// Enforce Android 10 audio downgrade rule: audio forwarding requires SDK >= 30 (Android 11+).
	if device.SDKInt > 0 && device.SDKInt < 30 {
		cfg.AudioEnabled = false
		cfg.AudioRoute = "device"
	} else if cfg.AudioRoute == "both" && device.SDKInt > 0 && device.SDKInt < 33 {
		// audio_dup=true requires Android 13 (API 33+); gracefully fall back to PC-only forwarding on Android 11-12.
		cfg.AudioRoute = "pc"
	}
	if cfg.InputMode != "uhid" {
		cfg.InputMode = "hybrid"
	}

	ctx, cancel := context.WithCancel(context.Background())
	s := &Session{
		id:            id,
		device:        device,
		cfg:           cfg,
		jarPath:       jarPath,
		serverVer:     serverVer,
		adbClient:     adbClient,
		clipCoord:     clipCoord,
		callbacks:     callbacks,
		state:         StateIdle,
		activeCodec:   cfg.VideoCodec,
		subscribers:   make(map[*StreamSubscriber]struct{}),
		ctx:           ctx,
		cancel:        cancel,
		reconnectNow:  make(chan struct{}, 1),
		done:          make(chan struct{}),
		backoffDelays: []time.Duration{1 * time.Second, 2 * time.Second, 4 * time.Second, 8 * time.Second},
		maxReconnect:  60 * time.Second,
	}
	s.launcherFn = func(lctx context.Context, opts LaunchOptions, onLog func(string)) (*RunningServer, error) {
		return LaunchServer(lctx, adbClient, opts, onLog)
	}
	return s
}

func applyPresetDefaults(cfg *SessionConfig) {
	switch cfg.Preset {
	case "low_latency":
		if cfg.MaxSize == 0 {
			cfg.MaxSize = 1280
		}
		if cfg.MaxFps == 0 {
			cfg.MaxFps = 60
		}
		if cfg.VideoBitRate == 0 {
			cfg.VideoBitRate = 4_000_000
		}
	case "high_quality":
		if cfg.MaxFps == 0 {
			cfg.MaxFps = 120
		}
		if cfg.VideoBitRate == 0 {
			cfg.VideoBitRate = 16_000_000
		}
	default: // balanced
		if cfg.Preset == "" {
			cfg.Preset = "balanced"
		}
		if cfg.MaxSize == 0 {
			cfg.MaxSize = 1920
		}
		if cfg.MaxFps == 0 {
			cfg.MaxFps = 60
		}
		if cfg.VideoBitRate == 0 {
			cfg.VideoBitRate = 8_000_000
		}
	}
	if cfg.VideoCodec != "h265" {
		cfg.VideoCodec = "h264"
	}
}

// SetLauncherForTest overrides the scrcpy-server launcher for unit/integration tests.
func (s *Session) SetLauncherForTest(fn LauncherFunc) {
	s.launcherFn = fn
}

// ID returns the session identifier.
func (s *Session) ID() string { return s.id }

// Serial returns the ADB serial bound to this session.
func (s *Session) Serial() string { return s.device.Serial }

// Summary returns a thread-safe snapshot of session metadata.
func (s *Session) Summary() SessionSummary {
	s.mu.RLock()
	defer s.mu.RUnlock()
	var pending []string
	if s.running != nil && s.cfg.StayAwake != s.stayAwakeAtLaunch {
		pending = append(pending, "stayAwake")
	}
	return SessionSummary{
		SessionID:            s.id,
		Serial:               s.device.Serial,
		DeviceKey:            s.device.DeviceKey,
		State:                s.state,
		VideoCodec:           s.activeCodec,
		Width:                s.videoWidth,
		Height:               s.videoHeight,
		AudioActive:          s.audioActive,
		AudioRoute:           s.cfg.AudioRoute,
		ScreenOff:            s.screenOffActive,
		StayAwake:            s.cfg.StayAwake,
		ClipboardSync:        s.cfg.ClipboardSync,
		InputMode:            s.cfg.InputMode,
		AppPackage:           strings.TrimPrefix(s.cfg.StartApp, "+"),
		AppName:              s.cfg.AppName,
		ReconnectAttempt:     s.reconnectAttempt,
		PendingRestartFields: pending,
	}
}

// Start launches the initial scrcpy-server connection and starts background streaming and reconnect management.
func (s *Session) Start(ctx context.Context) error {
	if s.device.State == "unauthorized" {
		return errs.New(errs.CodeDeviceUnauthorized, http.StatusPreconditionFailed, "device is unauthorized; approve USB debugging prompt on phone")
	}
	if s.device.State == "offline" {
		return errs.New(errs.CodeDeviceOffline, http.StatusConflict, "device is offline")
	}
	if s.device.SDKInt > 0 && s.device.SDKInt < 29 {
		return errs.New(errs.CodeAndroidUnsupported, http.StatusBadRequest, "PhoneMirror requires Android 10 (API 29) or higher")
	}

	if s.clipCoord != nil {
		s.clipCoord.SetSessionSync(s.id, s.cfg.ClipboardSync)
	}

	s.setState(StateStarting, "")
	srv, err := s.launchWithCodecFallback(ctx)
	if err != nil {
		s.setState(StateError, err.Error())
		if s.clipCoord != nil {
			s.clipCoord.RemoveSession(s.id)
		}
		return err
	}

	go s.lifecycleLoop(srv)
	return nil
}

func (s *Session) launchWithCodecFallback(ctx context.Context) (*RunningServer, error) {
	opts := s.buildLaunchOptions(s.activeCodec, "")
	srv, err := s.launcherFn(ctx, opts, s.handleServerLog)
	if err == nil {
		return srv, nil
	}

	// Step 1: If H.265 failed, fall back to default H.264 encoder.
	if s.activeCodec == "h265" {
		s.mu.Lock()
		s.activeCodec = "h264"
		s.mu.Unlock()
		s.emitAlert(errs.WarnVideoFallbackH264, "", "H.265 encoder unavailable; automatically fell back to H.264")
		opts = s.buildLaunchOptions("h264", "")
		if srv2, err2 := s.launcherFn(ctx, opts, s.handleServerLog); err2 == nil {
			return srv2, nil
		}
	}

	// Step 2: Smart encoder probing fallback — query available device H.264 encoders via list_encoders=true
	// and try an alternate hardware (then software) encoder if the primary default encoder failed on a quirky ROM.
	if s.adbClient != nil && s.jarPath != "" && ctx.Err() == nil {
		probeCtx, cancel := context.WithTimeout(ctx, 4*time.Second)
		encoders, probeErr := ListVideoEncoders(probeCtx, s.adbClient, s.device.Serial, s.jarPath, s.serverVer)
		cancel()
		if probeErr == nil && len(encoders) > 0 {
			var candidates []DeviceEncoder
			for _, enc := range encoders {
				if enc.Codec == "h264" && enc.Hardware {
					candidates = append(candidates, enc)
				}
			}
			for _, enc := range encoders {
				if enc.Codec == "h264" && !enc.Hardware {
					candidates = append(candidates, enc)
				}
			}
			// Try up to 2 alternate encoders so we don't stall startup.
			tried := 0
			for _, cand := range candidates {
				if tried >= 2 || ctx.Err() != nil {
					break
				}
				tried++
				altOpts := s.buildLaunchOptions("h264", cand.Name)
				if srvAlt, errAlt := s.launcherFn(ctx, altOpts, s.handleServerLog); errAlt == nil {
					s.mu.Lock()
					s.activeCodec = "h264"
					s.cfg.VideoEncoder = cand.Name
					s.mu.Unlock()
					return srvAlt, nil
				}
			}
		}
	}

	return nil, err
}

func (s *Session) buildLaunchOptions(codec, overrideEncoder string) LaunchOptions {
	s.mu.RLock()
	cfg := s.cfg
	s.mu.RUnlock()
	enc := cfg.VideoEncoder
	if overrideEncoder != "" {
		enc = overrideEncoder
	}
	return LaunchOptions{
		Serial:         s.device.Serial,
		JarPath:        s.jarPath,
		ServerVersion:  s.serverVer,
		VideoCodec:     codec,
		VideoEncoder:   enc,
		MaxSize:        cfg.MaxSize,
		MaxFps:         cfg.MaxFps,
		VideoBitRate:   cfg.VideoBitRate,
		AudioEnabled:   cfg.AudioEnabled,
		AudioDup:       cfg.AudioRoute == "both",
		StayAwake:      cfg.StayAwake,
		DisplayID:      cfg.DisplayID,
		NewDisplaySpec: cfg.NewDisplaySpec,
		StartApp:       cfg.StartApp,
	}
}

func (s *Session) lifecycleLoop(initial *RunningServer) {
	defer close(s.done)
	defer s.cleanupOnExit()

	current := initial
	for {
		if current != nil {
			s.runActiveServer(current)
			current = nil
		}

		if s.ctx.Err() != nil {
			return
		}

		// Automatic exponential backoff reconnect (1s -> 2s -> 4s -> 8s, up to 60s total).
		reconnectStart := time.Now()
		attempt := 0
		for {
			if s.ctx.Err() != nil {
				return
			}
			if time.Since(reconnectStart) >= s.maxReconnect {
				s.mu.Lock()
				s.reconnectAttempt = attempt
				s.mu.Unlock()
				s.setState(StateDisconnectedWaitManual, "reconnect window exceeded 60s")
				// Wait for either manual reconnect trigger or session close.
				select {
				case <-s.ctx.Done():
					return
				case <-s.reconnectNow:
					reconnectStart = time.Now()
					attempt = 0
				}
			}

			attempt++
			s.mu.Lock()
			s.reconnectAttempt = attempt
			s.mu.Unlock()
			s.setState(StateReconnecting, fmt.Sprintf("reconnecting (attempt %d)", attempt))

			delay := s.backoffDelays[len(s.backoffDelays)-1]
			if attempt-1 < len(s.backoffDelays) {
				delay = s.backoffDelays[attempt-1]
			}
			select {
			case <-s.ctx.Done():
				return
			case <-s.reconnectNow:
			case <-time.After(delay):
			}

			tryCtx, cancel := context.WithTimeout(s.ctx, 7*time.Second)
			srv, err := s.launchWithCodecFallback(tryCtx)
			cancel()
			if err == nil {
				current = srv
				break
			}
		}
	}
}

func (s *Session) runActiveServer(srv *RunningServer) {
	s.mu.Lock()
	s.running = srv
	s.stayAwakeAtLaunch = s.cfg.StayAwake
	s.reconnectAttempt = 0
	s.romWarned = false
	s.gopCache = nil
	s.gopBytes = 0
	screenOffDesired := s.cfg.ScreenOff
	uhidDesired := s.cfg.InputMode == "uhid"
	s.mu.Unlock()

	s.setState(StateStreaming, "")

	if screenOffDesired {
		_ = s.SetScreenOff(true)
	}
	if uhidDesired {
		_ = s.ensureUHID(true)
	}
	// scrcpy v3.x has no start_app server option (it would be silently ignored with a WARN),
	// so app windows must launch their app via the TYPE_START_APP control message after the
	// control socket is up. Re-sent on every server (re)launch since new_display recreates the
	// virtual display each time.
	if s.cfg.StartApp != "" {
		if err := s.sendControl(EncodeStartApp(s.cfg.StartApp)); err != nil {
			s.emitAlert(errs.WarnStartAppFailed, "", "failed to launch app on mirror display: "+err.Error())
		}
	}

	if s.device.SDKInt == 29 {
		s.emitAlert(errs.WarnAudioUnavailable, "", "Audio forwarding requires Android 11+; running video-only on Android 10")
	}

	stopStats := make(chan struct{})
	go s.statsLoop(stopStats)

	var wg sync.WaitGroup
	streamErrCh := make(chan error, 3)

	// Video stream reader
	wg.Add(1)
	go func() {
		defer wg.Done()
		streamErrCh <- s.videoReadLoop(srv.VideoConn)
	}()

	// Audio stream reader (optional)
	if srv.AudioConn != nil {
		wg.Add(1)
		go func() {
			defer wg.Done()
			s.audioReadLoop(srv.AudioConn)
		}()
	}

	// Device control message reader (clipboard + ACK + UHID output)
	wg.Add(1)
	go func() {
		defer wg.Done()
		streamErrCh <- s.controlReadLoop(srv.ControlConn)
	}()

	// Wait until context canceled or primary video/control stream drops.
	select {
	case <-s.ctx.Done():
	case <-streamErrCh:
	}

	close(stopStats)

	// Before closing control socket on shutdown, explicitly restore display power if we turned it off.
	s.restoreDisplayPowerIfNeeded(srv)
	srv.Close()
	wg.Wait()

	s.mu.Lock()
	if s.running == srv {
		s.running = nil
	}
	s.audioActive = false
	s.uhidActive = false
	s.mu.Unlock()
}

func (s *Session) videoReadLoop(conn io.Reader) error {
	codecID, initW, initH, err := ReadVideoCodecMeta(conn)
	if err != nil {
		return err
	}
	var codecName string
	var codecFlag byte
	switch codecID {
	case CodecIDH264:
		codecName = "h264"
		codecFlag = 0
	case CodecIDH265:
		codecName = "h265"
		codecFlag = 1
	case CodecIDNone, CodecIDErr:
		// If H.265 encoder failed at video stream init, switch to H.264 before reconnect loop relaunches.
		s.mu.Lock()
		if s.activeCodec == "h265" {
			s.activeCodec = "h264"
			s.mu.Unlock()
			s.emitAlert(errs.WarnVideoFallbackH264, "", "H.265 video stream failed on device; falling back to H.264")
		} else {
			s.mu.Unlock()
		}
		return fmt.Errorf("device returned disabled/error video codec id 0x%08x", codecID)
	default:
		return fmt.Errorf("unsupported video codec id 0x%08x", codecID)
	}

	s.mu.Lock()
	s.activeCodec = codecName
	s.videoWidth = initW
	s.videoHeight = initH
	s.mu.Unlock()

	const (
		maxGOPFrames = 60
		maxGOPBytes  = 8 * 1024 * 1024
	)

	for {
		pkt, err := ReadMediaPacket(conn)
		if err != nil {
			return err
		}

		if pkt.IsConfig {
			info := ParseCodecConfig(codecName, pkt.Data, initW, initH)
			if info.Width == 0 {
				info.Width = initW
			}
			if info.Height == 0 {
				info.Height = initH
			}
			cfgCopy := append([]byte(nil), pkt.Data...)
			cfgFrame := encodeVideoConfigFrame(codecFlag, info.Width, info.Height, info.CodecString, cfgCopy)

			// Update cached config and fan out to current subscribers under one lock so Subscribe() never interleaves stale config after new config (R2C-001).
			s.mu.Lock()
			s.lastVideoConfig = cfgCopy
			s.videoWidth = info.Width
			s.videoHeight = info.Height
			s.codecString = info.CodecString
			s.lastConfigFrame = cfgFrame
			s.gopCache = nil
			s.gopBytes = 0
			s.broadcastControlLocked(cfgFrame, true)
			s.mu.Unlock()
			continue
		}

		payload := pkt.Data
		if pkt.IsKey {
			s.mu.RLock()
			cfg := s.lastVideoConfig
			s.mu.RUnlock()
			if len(cfg) > 0 {
				combined := make([]byte, len(cfg)+len(pkt.Data))
				copy(combined, cfg)
				copy(combined[len(cfg):], pkt.Data)
				payload = combined
			}
		}

		frameBytes := encodeVideoDataFrame(pkt.IsKey, pkt.PTS, payload)
		outFrame := OutboundFrame{
			Type:  FrameVideoData,
			IsKey: pkt.IsKey,
			Data:  frameBytes,
		}

		// Atomically update GOP cache and fan out to registered subscribers under s.mu so Subscribe() replays a strictly contiguous prefix before live frames (R2C-001).
		s.mu.Lock()
		if pkt.IsKey {
			s.gopCache = []OutboundFrame{outFrame}
			s.gopBytes = len(frameBytes)
		} else if len(s.gopCache) > 0 {
			if len(s.gopCache) < maxGOPFrames && s.gopBytes+len(frameBytes) <= maxGOPBytes {
				s.gopCache = append(s.gopCache, outFrame)
				s.gopBytes += len(frameBytes)
			} else {
				// GOP exceeded cap; clear cache so late subscribers trigger ResetVideo instead of playing a truncated GOP.
				s.gopCache = nil
				s.gopBytes = 0
			}
		}
		needReset := s.broadcastVideoLocked(outFrame)
		s.mu.Unlock()

		s.frameCount.Add(1)
		s.byteCount.Add(uint64(len(payload)))
		if needReset {
			s.requestVideoResetDebounced()
		}
	}
}

func (s *Session) audioReadLoop(conn io.Reader) {
	codecID, err := ReadAudioCodecMeta(conn)
	if err != nil {
		return
	}
	if codecID == CodecIDNone || codecID == CodecIDErr {
		s.mu.Lock()
		s.audioActive = false
		s.mu.Unlock()
		s.emitAlert(errs.WarnAudioUnavailable, "", "Device declined audio capture; continuing in video-only mode")
		return
	}

	audioCfgFrame := encodeAudioConfigFrame(48000, 2, 1)
	s.mu.Lock()
	s.audioActive = true
	s.lastAudioConfig = audioCfgFrame
	s.mu.Unlock()
	s.broadcastControl(audioCfgFrame, true)

	for {
		pkt, err := ReadMediaPacket(conn)
		if err != nil {
			s.mu.Lock()
			s.audioActive = false
			s.mu.Unlock()
			return
		}
		if pkt.IsConfig || len(pkt.Data) == 0 {
			continue
		}
		frame := encodeAudioDataFrame(pkt.PTS, pkt.Data)
		s.broadcastAudio(frame)
	}
}

func (s *Session) controlReadLoop(conn io.Reader) error {
	for {
		msg, err := ReadDeviceMessage(conn)
		if err != nil {
			return err
		}
		switch msg.Type {
		case DeviceMsgAckClipboard:
			if s.clipCoord != nil {
				s.clipCoord.HandleDeviceAck(msg.Sequence)
			}
		case DeviceMsgClipboard:
			if s.clipCoord != nil {
				s.clipCoord.HandleDeviceClipboard(s.id, s.device.Serial, msg.Text)
			}
		case DeviceMsgUHIDOutput:
			// Keyboard LED reports acknowledged silently.
		}
	}
}

func (s *Session) statsLoop(stop <-chan struct{}) {
	ticker := time.NewTicker(1 * time.Second)
	defer ticker.Stop()
	for {
		select {
		case <-stop:
			return
		case <-s.ctx.Done():
			return
		case <-ticker.C:
			frames := s.frameCount.Swap(0)
			bytesRead := s.byteCount.Swap(0)
			s.mu.RLock()
			payload, _ := json.Marshal(map[string]any{
				"fps":              frames,
				"bitrateKbps":      (bytesRead * 8) / 1000,
				"audioActive":      s.audioActive,
				"state":            s.state,
				"reconnectAttempt": s.reconnectAttempt,
				"screenOff":        s.screenOffActive,
			})
			s.mu.RUnlock()
			s.broadcastControl(encodeJSONFrame(FrameSessionStats, payload), false)
		}
	}
}

func (s *Session) handleServerLog(line string) {
	if DetectInputPermissionDenied(line) {
		s.mu.Lock()
		already := s.romWarned
		s.romWarned = true
		vendor := s.device.Vendor
		s.mu.Unlock()
		if !already {
			s.emitAlert(
				errs.WarnInputPermissionDenied,
				vendor,
				"Input injection was denied by Android security policy (INJECT_EVENTS); enable USB debugging security settings on your phone",
			)
		}
	}
}

func (s *Session) emitAlert(code, vendor, message string) {
	payload, _ := json.Marshal(map[string]any{
		"code":    code,
		"vendor":  vendor,
		"message": message,
	})
	s.broadcastControl(encodeJSONFrame(FrameSessionAlert, payload), true)
	if s.callbacks.OnWarning != nil {
		s.callbacks.OnWarning(s.id, code, vendor, message)
	}
}

func (s *Session) setState(next SessionState, reason string) {
	s.mu.Lock()
	if s.state == next && reason == "" {
		s.mu.Unlock()
		return
	}
	s.state = next
	audioActive := s.audioActive
	screenOff := s.screenOffActive
	attempt := s.reconnectAttempt
	s.mu.Unlock()

	statsPayload, _ := json.Marshal(map[string]any{
		"fps":              0,
		"bitrateKbps":      0,
		"audioActive":      audioActive,
		"state":            next,
		"reconnectAttempt": attempt,
		"screenOff":        screenOff,
	})
	s.broadcastControl(encodeJSONFrame(FrameSessionStats, statsPayload), true)

	if s.callbacks.OnStateChanged != nil {
		s.callbacks.OnStateChanged(s.id, s.device.Serial, next, reason)
	}
}

// requestVideoResetDebounced sends ControlMsgResetVideo (17) at most once per second to request a fresh IDR keyframe.
func (s *Session) requestVideoResetDebounced() {
	s.mu.Lock()
	if s.running == nil || time.Since(s.lastVideoResetAt) < time.Second {
		s.mu.Unlock()
		return
	}
	s.lastVideoResetAt = time.Now()
	s.mu.Unlock()
	go func() {
		_ = s.sendControl(EncodeResetVideo())
	}()
}

// Subscribe registers a new data-plane WebSocket subscriber and atomically replays latest configs & cached GOP
// BEFORE exposing sub in s.subscribers so live frames can never interleave or drop P-frames (R2C-001).
func (s *Session) Subscribe() *StreamSubscriber {
	sub := &StreamSubscriber{
		VideoCh:   make(chan OutboundFrame, 64),
		AudioCh:   make(chan []byte, 32),
		ControlCh: make(chan []byte, 32),
	}
	sub.needKeyframe.Store(true)

	needReset := false

	s.mu.Lock()
	if len(s.lastConfigFrame) > 0 {
		select {
		case sub.ControlCh <- s.lastConfigFrame:
		default:
		}
	}
	if len(s.lastAudioConfig) > 0 {
		select {
		case sub.ControlCh <- s.lastAudioConfig:
		default:
		}
	}
	statsPayload, _ := json.Marshal(map[string]any{
		"fps":              0,
		"bitrateKbps":      0,
		"audioActive":      s.audioActive,
		"state":            s.state,
		"reconnectAttempt": s.reconnectAttempt,
		"screenOff":        s.screenOffActive,
	})
	select {
	case sub.ControlCh <- encodeJSONFrame(FrameSessionStats, statsPayload):
	default:
	}

	// Replay cached contiguous GOP starting with IDR keyframe while holding s.mu, before sub is registered.
	if len(s.gopCache) > 0 && s.gopCache[0].IsKey && len(s.gopCache) <= cap(sub.VideoCh) {
		replayedAll := true
		for _, f := range s.gopCache {
			select {
			case sub.VideoCh <- f:
			default:
				replayedAll = false
			}
		}
		if replayedAll {
			sub.needKeyframe.Store(false)
		} else if s.running != nil {
			needReset = true
		}
	} else if s.running != nil && len(s.lastConfigFrame) > 0 {
		needReset = true
	}

	// Register only after initial replay completes so subsequent broadcasts strictly follow the replayed prefix.
	s.subscribers[sub] = struct{}{}
	s.mu.Unlock()

	if needReset {
		s.requestVideoResetDebounced()
	}

	return sub
}

// Unsubscribe removes a subscriber from frame fan-out.
func (s *Session) Unsubscribe(sub *StreamSubscriber) {
	s.mu.Lock()
	delete(s.subscribers, sub)
	s.mu.Unlock()
}

// broadcastVideoLocked must be called with s.mu held (read or write lock).
func (s *Session) broadcastVideoLocked(frame OutboundFrame) bool {
	needReset := false
	for sub := range s.subscribers {
		if sub.needKeyframe.Load() {
			if !frame.IsKey {
				// Subscriber is waiting for an IDR while non-key frames are arriving (e.g., phone woke up
				// after being opened locked/sleeping) -> request an immediate IDR via ResetVideo (debounced).
				needReset = true
				continue
			}
			sub.needKeyframe.Store(false)
		}
		select {
		case sub.VideoCh <- frame:
		default:
			// Backpressure protection: drop stale frames and wait for / request fresh IDR keyframe.
			if frame.IsKey {
				select {
				case <-sub.VideoCh:
				default:
				}
				select {
				case sub.VideoCh <- frame:
				default:
					sub.needKeyframe.Store(true)
					needReset = true
				}
			} else {
				sub.needKeyframe.Store(true)
				needReset = true
			}
		}
	}
	return needReset
}

func (s *Session) broadcastAudio(frame []byte) {
	s.mu.RLock()
	for sub := range s.subscribers {
		select {
		case sub.AudioCh <- frame:
		default:
			// Drop oldest packet on slow audio consumer to keep latency bounded.
			select {
			case <-sub.AudioCh:
			default:
			}
			select {
			case sub.AudioCh <- frame:
			default:
			}
		}
	}
	s.mu.RUnlock()
}

func (s *Session) broadcastControl(frame []byte, critical bool) {
	s.mu.RLock()
	s.broadcastControlLocked(frame, critical)
	s.mu.RUnlock()
}

func (s *Session) broadcastControlLocked(frame []byte, critical bool) {
	for sub := range s.subscribers {
		select {
		case sub.ControlCh <- frame:
		default:
			if !critical {
				// Periodic stats can be safely skipped when client control buffer is full.
				continue
			}
			// Critical frames (VIDEO_CONFIG, AUDIO_CONFIG, SESSION_ALERT, state transitions):
			// evict oldest queued entry to ensure latest config/alert is never dropped.
			select {
			case <-sub.ControlCh:
			default:
			}
			select {
			case sub.ControlCh <- frame:
			default:
			}
		}
	}
}

func (s *Session) sendControl(data []byte) error {
	s.mu.RLock()
	srv := s.running
	s.mu.RUnlock()
	if srv == nil || srv.ControlConn == nil {
		return errors.New("session control socket is not active")
	}
	s.ctrlWriteMu.Lock()
	defer s.ctrlWriteMu.Unlock()
	_ = srv.ControlConn.SetWriteDeadline(time.Now().Add(2 * time.Second))
	_, err := srv.ControlConn.Write(data)
	return err
}

func (s *Session) restoreDisplayPowerIfNeeded(srv *RunningServer) {
	s.mu.RLock()
	needRestore := s.screenOffActive || s.everTurnedOff
	s.mu.RUnlock()
	if !needRestore || srv == nil || srv.ControlConn == nil {
		return
	}
	s.ctrlWriteMu.Lock()
	_ = srv.ControlConn.SetWriteDeadline(time.Now().Add(500 * time.Millisecond))
	_, _ = srv.ControlConn.Write(EncodeSetDisplayPower(true))
	s.ctrlWriteMu.Unlock()
	// Give scrcpy-server a short moment to apply display power restore before socket teardown triggers cleanup=true.
	time.Sleep(80 * time.Millisecond)
}

// SetScreenOff turns the physical phone display off or on while mirroring continues.
func (s *Session) SetScreenOff(off bool) error {
	if err := s.sendControl(EncodeSetDisplayPower(!off)); err != nil {
		return err
	}
	s.mu.Lock()
	s.cfg.ScreenOff = off
	s.screenOffActive = off
	if off {
		s.everTurnedOff = true
	}
	s.mu.Unlock()
	return nil
}

func (s *Session) ensureUHID(enable bool) error {
	s.mu.Lock()
	currently := s.uhidActive
	s.mu.Unlock()
	if enable == currently {
		return nil
	}
	if enable {
		if err := s.sendControl(EncodeUHIDCreate(UHIDKeyboardID, "PhoneMirror Keyboard")); err != nil {
			return err
		}
	} else {
		if err := s.sendControl(EncodeUHIDDestroy(UHIDKeyboardID)); err != nil {
			return err
		}
	}
	s.mu.Lock()
	s.uhidActive = enable
	s.mu.Unlock()
	return nil
}

// Patch updates mutable runtime settings on a live session.
func (s *Session) Patch(patch SessionPatch) error {
	if patch.ScreenOff != nil {
		if err := s.SetScreenOff(*patch.ScreenOff); err != nil {
			return err
		}
	}
	if patch.StayAwake != nil {
		s.mu.Lock()
		s.cfg.StayAwake = *patch.StayAwake
		s.mu.Unlock()
	}
	if patch.ClipboardSync != nil {
		s.mu.Lock()
		s.cfg.ClipboardSync = *patch.ClipboardSync
		s.mu.Unlock()
		if s.clipCoord != nil {
			s.clipCoord.SetSessionSync(s.id, *patch.ClipboardSync)
		}
	}
	if patch.InputMode != nil {
		mode := *patch.InputMode
		if mode != "hybrid" && mode != "uhid" {
			return errs.New(errs.CodeInvalidRequest, http.StatusBadRequest, "inputMode must be 'hybrid' or 'uhid'")
		}
		s.mu.Lock()
		s.cfg.InputMode = mode
		s.mu.Unlock()
		_ = s.ensureUHID(mode == "uhid")
	}
	return nil
}

// SendHostClipboard pushes host clipboard text to this device using SET_CLIPBOARD(paste=false).
func (s *Session) SendHostClipboard(seq uint64, text string) error {
	return s.sendControl(EncodeSetClipboard(seq, false, text))
}

// HandleClientFrame decodes an uplink binary data-plane frame from a Mirror Renderer and dispatches it to scrcpy-server.
// Returns an optional immediate reply frame (used for PING -> PONG).
func (s *Session) HandleClientFrame(raw []byte) ([]byte, error) {
	if len(raw) < 2 {
		return nil, errors.New("binary frame too short")
	}
	frameType := raw[0]
	flags := raw[1]
	payload := raw[2:]

	switch frameType {
	case CmdTouchEvent:
		// pointerId(i64=8) + x(i32=4) + y(i32=4) + screenW(u16=2) + screenH(u16=2) + pressure(u16=2) + buttons(u32=4) = 26B
		if len(payload) < 26 {
			return nil, errors.New("truncated TOUCH_EVENT payload")
		}
		pointerID := int64(binary.BigEndian.Uint64(payload[0:8]))
		x := int32(binary.BigEndian.Uint32(payload[8:12]))
		y := int32(binary.BigEndian.Uint32(payload[12:16]))
		sw := binary.BigEndian.Uint16(payload[16:18])
		sh := binary.BigEndian.Uint16(payload[18:20])
		pressure := binary.BigEndian.Uint16(payload[20:22])
		buttons := binary.BigEndian.Uint32(payload[22:26])
		actionBtn := uint32(0)
		if pointerID == -1 {
			if flags == 0 || flags == 1 {
				actionBtn = 1 // AMOTION_EVENT_BUTTON_PRIMARY for mouse pointer only
			}
		} else {
			// Per scrcpy v3.x spec, non-mouse touch fingers (pointerId >= 0, e.g. pinch zoom) must keep buttons=0 & actionButton=0.
			buttons = 0
		}
		return nil, s.sendControl(EncodeInjectTouchEvent(flags, pointerID, x, y, sw, sh, pressure, actionBtn, buttons))

	case CmdScrollEvent:
		// x(4) + y(4) + sw(2) + sh(2) + hScroll(4) + vScroll(4) + buttons(4) = 24B
		if len(payload) < 24 {
			return nil, errors.New("truncated SCROLL_EVENT payload")
		}
		x := int32(binary.BigEndian.Uint32(payload[0:4]))
		y := int32(binary.BigEndian.Uint32(payload[4:8]))
		sw := binary.BigEndian.Uint16(payload[8:10])
		sh := binary.BigEndian.Uint16(payload[10:12])
		hScroll := float32FromBits(binary.BigEndian.Uint32(payload[12:16]))
		vScroll := float32FromBits(binary.BigEndian.Uint32(payload[16:20]))
		buttons := binary.BigEndian.Uint32(payload[20:24])
		return nil, s.sendControl(EncodeInjectScrollEvent(x, y, sw, sh, hScroll, vScroll, buttons))

	case CmdKeyEvent:
		// keycode(4) + repeat(4) + metaState(4) = 12B
		if len(payload) < 12 {
			return nil, errors.New("truncated KEY_EVENT payload")
		}
		keycode := binary.BigEndian.Uint32(payload[0:4])
		repeat := binary.BigEndian.Uint32(payload[4:8])
		meta := binary.BigEndian.Uint32(payload[8:12])
		return nil, s.sendControl(EncodeInjectKeycode(flags, keycode, repeat, meta))

	case CmdTextIMECommit:
		if len(payload) < 4 {
			return nil, errors.New("truncated TEXT_IME_COMMIT payload")
		}
		textLen := int(binary.BigEndian.Uint32(payload[0:4]))
		if len(payload) < 4+textLen {
			return nil, errors.New("incomplete TEXT_IME_COMMIT text")
		}
		text := string(payload[4 : 4+textLen])
		if text == "" {
			return nil, nil
		}
		// Pure short ASCII can go directly via INJECT_TEXT without touching phone clipboard.
		if isPrintableASCII(text) && len(text) <= 32 {
			return nil, s.sendControl(EncodeInjectText(text))
		}
		safeText := TruncateUTF8Bytes(text, MaxClipboardTextBytes)
		var seq uint64
		if s.clipCoord != nil {
			seq, _ = s.clipCoord.PrepareIMEInject(safeText)
		}
		return nil, s.sendControl(EncodeSetClipboard(seq, true, safeText))

	case CmdAction:
		return nil, s.handleActionCommand(flags, payload)

	case CmdUHIDReport:
		if len(payload) < 8 {
			return nil, errors.New("truncated UHID_KEY_REPORT payload")
		}
		_ = s.ensureUHID(true)
		return nil, s.sendControl(EncodeUHIDInput(UHIDKeyboardID, payload[:8]))

	case CmdPing:
		if len(payload) < 8 {
			return nil, errors.New("truncated PING payload")
		}
		pong := make([]byte, 10)
		pong[0] = FramePong
		pong[1] = 0
		copy(pong[2:10], payload[:8])
		return pong, nil

	default:
		return nil, fmt.Errorf("unknown client binary frame opcode 0x%02x", frameType)
	}
}

func (s *Session) handleActionCommand(cmd byte, payload []byte) error {
	tapKey := func(keycode uint32) error {
		if err := s.sendControl(EncodeInjectKeycode(0, keycode, 0, 0)); err != nil {
			return err
		}
		return s.sendControl(EncodeInjectKeycode(1, keycode, 0, 0))
	}

	switch cmd {
	case ActionBack:
		if err := s.sendControl(EncodeBackOrScreenOn(0)); err != nil {
			return err
		}
		return s.sendControl(EncodeBackOrScreenOn(1))
	case ActionHome:
		return tapKey(AndroidKeyHome)
	case ActionAppSwitch:
		return tapKey(AndroidKeyAppSwitch)
	case ActionVolUp:
		return tapKey(AndroidKeyVolumeUp)
	case ActionVolDown:
		return tapKey(AndroidKeyVolumeDown)
	case ActionPower:
		return tapKey(AndroidKeyPower)
	case ActionRotate:
		return s.sendControl(EncodeRotateDevice())
	case ActionScreenOff:
		off := len(payload) > 0 && payload[0] != 0
		return s.SetScreenOff(off)
	case ActionExpandNotif:
		return s.sendControl(EncodeExpandNotifPanel())
	case ActionPastePreflight:
		if s.clipCoord != nil && s.clipCoord.IsSessionSyncEnabled(s.id) {
			if seq, text, ok := s.clipCoord.PreparePreflightSync(); ok {
				return s.sendControl(EncodeSetClipboard(seq, false, text))
			}
		}
		return nil
	case ActionResetVideo:
		s.requestVideoResetDebounced()
		return nil
	default:
		return fmt.Errorf("unknown action command %d", cmd)
	}
}

// TriggerReconnect immediately wakes the reconnect loop when waiting in backoff or manual mode.
func (s *Session) TriggerReconnect() {
	select {
	case s.reconnectNow <- struct{}{}:
	default:
	}
}

// Close terminates the session gracefully, restoring phone display power before releasing sockets.
func (s *Session) Close() {
	s.closeOnce.Do(func() {
		s.setState(StateClosing, "")
		s.cancel()
		select {
		case <-s.done:
		case <-time.After(1200 * time.Millisecond):
		}
	})
}

func (s *Session) cleanupOnExit() {
	if s.clipCoord != nil {
		s.clipCoord.RemoveSession(s.id)
	}
	s.setState(StateClosed, "")
}

func isPrintableASCII(s string) bool {
	if !utf8.ValidString(s) {
		return false
	}
	for i := 0; i < len(s); i++ {
		if s[i] < 0x20 || s[i] > 0x7E {
			return false
		}
	}
	return true
}

func encodeVideoConfigFrame(codecFlag byte, width, height uint32, codecStr string, annexB []byte) []byte {
	cBytes := []byte(codecStr)
	buf := make([]byte, 2+4+4+2+len(cBytes)+len(annexB))
	buf[0] = FrameVideoConfig
	buf[1] = codecFlag
	binary.BigEndian.PutUint32(buf[2:6], width)
	binary.BigEndian.PutUint32(buf[6:10], height)
	binary.BigEndian.PutUint16(buf[10:12], uint16(len(cBytes)))
	copy(buf[12:12+len(cBytes)], cBytes)
	copy(buf[12+len(cBytes):], annexB)
	return buf
}

func encodeVideoDataFrame(isKey bool, ptsUs uint64, annexB []byte) []byte {
	buf := make([]byte, 2+8+len(annexB))
	buf[0] = FrameVideoData
	if isKey {
		buf[1] = 1
	}
	binary.BigEndian.PutUint64(buf[2:10], ptsUs)
	copy(buf[10:], annexB)
	return buf
}

func encodeAudioConfigFrame(sampleRate uint32, channels, codec byte) []byte {
	buf := make([]byte, 2+4+1+1)
	buf[0] = FrameAudioConfig
	buf[1] = 0
	binary.BigEndian.PutUint32(buf[2:6], sampleRate)
	buf[6] = channels
	buf[7] = codec
	return buf
}

func encodeAudioDataFrame(ptsUs uint64, opus []byte) []byte {
	buf := make([]byte, 2+8+len(opus))
	buf[0] = FrameAudioData
	buf[1] = 0
	binary.BigEndian.PutUint64(buf[2:10], ptsUs)
	copy(buf[10:], opus)
	return buf
}

func encodeJSONFrame(frameType byte, payload []byte) []byte {
	buf := make([]byte, 2+len(payload))
	buf[0] = frameType
	buf[1] = 0
	copy(buf[2:], payload)
	return buf
}

func float32FromBits(b uint32) float32 {
	// Standard IEEE-754 float32 conversion without unsafe.
	return mathFloat32frombits(b)
}
