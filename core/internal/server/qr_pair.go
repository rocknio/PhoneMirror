package server

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"fmt"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/phonemirror/core/internal/errs"
	"github.com/phonemirror/core/internal/mdns"
)

// QRPairSession describes an active Android 11+ QR code wireless debugging pairing session.
// Standard payload format parsed by Android Settings -> Wireless debugging -> Pair device with QR code:
//   WIFI:T:ADB;S:<serviceName>;P:<password>;;
type QRPairSession struct {
	ID          string `json:"id"`
	ServiceName string `json:"serviceName"`
	Password    string `json:"password"`
	QRPayload   string `json:"qrPayload"`
	State       string `json:"state"` // "waiting" | "pairing" | "paired" | "failed" | "canceled"
	PairedAddr  string `json:"pairedAddr,omitempty"`
	Error       string `json:"error,omitempty"`
	ExpiresAt   int64  `json:"expiresAtUnixMs"`
}

type qrPairManager struct {
	mu     sync.Mutex
	active *qrPairActive
}

type qrPairActive struct {
	session QRPairSession
	cancel  context.CancelFunc
	done    chan struct{}
}

func randomHexString(nBytes int) string {
	b := make([]byte, nBytes)
	_, _ = rand.Read(b)
	return hex.EncodeToString(b)
}

func (s *AppServer) handleStartQRPair(w http.ResponseWriter, r *http.Request) {
	if s.qrMgr == nil {
		writeError(w, http.StatusServiceUnavailable, errs.CodeInternal, "QR pairing manager unavailable", nil)
		return
	}

	// Cancel any previous active QR pairing attempt before starting a fresh one.
	s.cancelActiveQRPair()

	id := "qr_" + randomHexString(6)
	serviceName := "studio-" + randomHexString(5)
	password := randomHexString(6)
	payload := fmt.Sprintf("WIFI:T:ADB;S:%s;P:%s;;", serviceName, password)
	expires := time.Now().Add(3 * time.Minute)

	ctx, cancel := context.WithDeadline(context.Background(), expires)
	act := &qrPairActive{
		session: QRPairSession{
			ID:          id,
			ServiceName: serviceName,
			Password:    password,
			QRPayload:   payload,
			State:       "waiting",
			ExpiresAt:   expires.UnixMilli(),
		},
		cancel: cancel,
		done:   make(chan struct{}),
	}

	s.qrMgr.mu.Lock()
	s.qrMgr.active = act
	s.qrMgr.mu.Unlock()

	go s.runQRPairWatcher(ctx, act)
	writeOK(w, act.session)
}

func (s *AppServer) handleGetQRPairStatus(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	if s.qrMgr == nil {
		writeError(w, http.StatusNotFound, errs.CodeNotFound, "QR pairing session not found", nil)
		return
	}
	s.qrMgr.mu.Lock()
	act := s.qrMgr.active
	if act == nil || (id != "" && act.session.ID != id) {
		s.qrMgr.mu.Unlock()
		writeError(w, http.StatusNotFound, errs.CodeNotFound, "QR pairing session not found", nil)
		return
	}
	snap := act.session
	s.qrMgr.mu.Unlock()
	writeOK(w, snap)
}

func (s *AppServer) handleCancelQRPair(w http.ResponseWriter, r *http.Request) {
	s.cancelActiveQRPair()
	writeOK(w, map[string]bool{"canceled": true})
}

func (s *AppServer) cancelActiveQRPair() {
	if s.qrMgr == nil {
		return
	}
	s.qrMgr.mu.Lock()
	act := s.qrMgr.active
	if act != nil {
		if act.session.State == "waiting" || act.session.State == "pairing" {
			act.session.State = "canceled"
		}
		act.cancel()
	}
	s.qrMgr.mu.Unlock()
}

// runQRPairWatcher watches mDNS (both our pure-Go Discovery AND ADB's own `host:mdns:services`)
// for the phone's `_adb-tls-pairing._tcp` advertisement matching `serviceName`. Once found, it
// immediately calls `PairWireless` and auto-connects the phone's `_adb-tls-connect._tcp` endpoint.
func (s *AppServer) runQRPairWatcher(ctx context.Context, act *qrPairActive) {
	defer close(act.done)
	defer act.cancel()

	targetLower := strings.ToLower(act.session.ServiceName)
	password := act.session.Password

	matchPairingAddr := func() string {
		if s.discovery != nil {
			for _, dev := range s.discovery.Devices() {
				if dev.ServiceType == "pairing" && strings.Contains(strings.ToLower(dev.InstanceName), targetLower) && dev.Address != "" {
					return dev.Address
				}
			}
		}
		// Fallback: query ADB daemon's built-in mDNS cache (`host:mdns:services`) which works even when UDP 5353 multicast is restricted.
		if s.adbClient != nil {
			qCtx, cancel := context.WithTimeout(ctx, 1200*time.Millisecond)
			raw, err := s.adbClient.HostQuery(qCtx, "host:mdns:services")
			cancel()
			if err == nil {
				if addr := parseADBMdnsServiceAddr(raw, "_adb-tls-pairing._tcp", targetLower); addr != "" {
					return addr
				}
			}
		}
		return ""
	}

	findConnectAddrForIP := func(ip string) string {
		if ip == "" {
			return ""
		}
		if s.discovery != nil {
			for _, dev := range s.discovery.Devices() {
				if dev.ServiceType == "connect" && dev.IP == ip && dev.Address != "" {
					return dev.Address
				}
			}
		}
		if s.adbClient != nil {
			qCtx, cancel := context.WithTimeout(ctx, 1200*time.Millisecond)
			raw, err := s.adbClient.HostQuery(qCtx, "host:mdns:services")
			cancel()
			if err == nil {
				if addr := parseADBMdnsConnectByIP(raw, ip); addr != "" {
					return addr
				}
			}
		}
		return ""
	}

	var unsub func()
	mdnsWake := make(chan struct{}, 1)
	if s.discovery != nil {
		unsub = s.discovery.Subscribe(func(_ []mdns.DiscoveredDevice) {
			select {
			case mdnsWake <- struct{}{}:
			default:
			}
		})
		defer unsub()
	}

	ticker := time.NewTicker(800 * time.Millisecond)
	defer ticker.Stop()

	for {
		pairAddr := matchPairingAddr()
		if pairAddr != "" {
			s.qrMgr.mu.Lock()
			act.session.State = "pairing"
			s.qrMgr.mu.Unlock()

			pairCtx, pCancel := context.WithTimeout(ctx, 10*time.Second)
			_, err := s.adbClient.PairWireless(pairCtx, pairAddr, password, "")
			pCancel()
			if err != nil {
				s.qrMgr.mu.Lock()
				act.session.State = "failed"
				act.session.Error = err.Error()
				s.qrMgr.mu.Unlock()
				return
			}

			// After pairing succeeds, Android immediately advertises `_adb-tls-connect._tcp` on the same IP;
			// wait briefly and auto-connect so the phone shows up in the device list automatically.
			ip := ""
			if idx := strings.LastIndex(pairAddr, ":"); idx > 0 {
				ip = pairAddr[:idx]
			}
			connectedAddr := pairAddr
		connectLoop:
			for attempt := 0; attempt < 6; attempt++ {
				if connAddr := findConnectAddrForIP(ip); connAddr != "" {
					cCtx, cCancel := context.WithTimeout(ctx, 5*time.Second)
					if _, cErr := s.adbClient.ConnectWireless(cCtx, connAddr); cErr == nil {
						connectedAddr = connAddr
						cCancel()
						break connectLoop
					}
					cCancel()
				}
				select {
				case <-ctx.Done():
					break connectLoop
				case <-time.After(500 * time.Millisecond):
				}
			}

			s.qrMgr.mu.Lock()
			act.session.State = "paired"
			act.session.PairedAddr = connectedAddr
			s.qrMgr.mu.Unlock()
			if s.tracker != nil {
				rCtx, rCancel := context.WithTimeout(context.Background(), 3*time.Second)
				_, _ = s.tracker.RefreshNow(rCtx)
				rCancel()
			}
			return
		}

		select {
		case <-ctx.Done():
			s.qrMgr.mu.Lock()
			if act.session.State == "waiting" {
				act.session.State = "failed"
				act.session.Error = "QR pairing timed out"
			}
			s.qrMgr.mu.Unlock()
			return
		case <-mdnsWake:
		case <-ticker.C:
		}
	}
}

// parseADBMdnsServiceAddr parses lines from `host:mdns:services`:
//   studio-abc123	_adb-tls-pairing._tcp	192.168.0.110:37123
func parseADBMdnsServiceAddr(raw, serviceFilter, instanceSubstrLower string) string {
	for _, line := range strings.Split(raw, "\n") {
		fields := strings.Fields(strings.TrimSpace(line))
		if len(fields) < 3 {
			continue
		}
		addr := fields[len(fields)-1]
		svc := fields[len(fields)-2]
		inst := strings.Join(fields[:len(fields)-2], " ")
		if !strings.Contains(svc, serviceFilter) {
			continue
		}
		if strings.Contains(strings.ToLower(inst), instanceSubstrLower) {
			return addr
		}
	}
	return ""
}

func parseADBMdnsConnectByIP(raw, ip string) string {
	prefix := ip + ":"
	for _, line := range strings.Split(raw, "\n") {
		fields := strings.Fields(strings.TrimSpace(line))
		if len(fields) < 3 {
			continue
		}
		addr := fields[len(fields)-1]
		svc := fields[len(fields)-2]
		if strings.Contains(svc, "_adb-tls-connect._tcp") && strings.HasPrefix(addr, prefix) {
			return addr
		}
	}
	return ""
}
