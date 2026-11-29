package server

import (
	"encoding/json"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/gorilla/websocket"
	"github.com/phonemirror/core/internal/adb"
)

type controlClient struct {
	conn *websocket.Conn
	send chan []byte
}

// ControlHub manages subscribers to /ws/control (typically the single Electron Main connection).
type ControlHub struct {
	mu      sync.RWMutex
	clients map[*controlClient]struct{}
}

// NewControlHub constructs a ControlHub.
func NewControlHub() *ControlHub {
	return &ControlHub{
		clients: make(map[*controlClient]struct{}),
	}
}

// Broadcast serializes event as JSON and delivers it to all connected /ws/control clients.
func (h *ControlHub) Broadcast(evt ControlEvent) {
	data, err := json.Marshal(evt)
	if err != nil {
		return
	}
	h.mu.RLock()
	list := make([]*controlClient, 0, len(h.clients))
	for c := range h.clients {
		list = append(list, c)
	}
	h.mu.RUnlock()

	for _, c := range list {
		select {
		case c.send <- data:
		default:
			// Drop oldest event to keep control channel responsive.
			select {
			case <-c.send:
			default:
			}
			select {
			case c.send <- data:
			default:
			}
		}
	}
}

func (s *AppServer) handleControlWS(w http.ResponseWriter, r *http.Request) {
	if !s.authenticateWS(r) {
		writeError(w, http.StatusUnauthorized, "ERR_UNAUTHORIZED", "invalid or missing auth token", nil)
		return
	}
	conn, err := s.upgrader.Upgrade(w, r, nil)
	if err != nil {
		return
	}

	client := &controlClient{
		conn: conn,
		send: make(chan []byte, 64),
	}

	// Enqueue initial snapshot before registering in controlHub so concurrent broadcasts cannot fill the channel and deadlock.
	var connected []adb.Device
	if s.tracker != nil {
		connected = s.tracker.Devices()
	}
	initEvt := ControlEvent{
		Type:       "devices_updated",
		Connected:  connected,
		Discovered: s.filterDiscovered(),
	}
	if b, mErr := json.Marshal(initEvt); mErr == nil {
		select {
		case client.send <- b:
		default:
		}
	}

	s.controlHub.mu.Lock()
	s.controlHub.clients[client] = struct{}{}
	s.controlHub.mu.Unlock()

	defer func() {
		s.controlHub.mu.Lock()
		delete(s.controlHub.clients, client)
		s.controlHub.mu.Unlock()
		_ = conn.Close()
	}()

	done := make(chan struct{})
	go func() {
		defer close(done)
		conn.SetReadLimit(64 * 1024)
		for {
			if _, _, rErr := conn.ReadMessage(); rErr != nil {
				return
			}
		}
	}()

	pingTicker := time.NewTicker(25 * time.Second)
	defer pingTicker.Stop()

	for {
		select {
		case <-done:
			return
		case msg := <-client.send:
			_ = conn.SetWriteDeadline(time.Now().Add(5 * time.Second))
			if err := conn.WriteMessage(websocket.TextMessage, msg); err != nil {
				return
			}
		case <-pingTicker.C:
			_ = conn.SetWriteDeadline(time.Now().Add(5 * time.Second))
			if err := conn.WriteMessage(websocket.PingMessage, nil); err != nil {
				return
			}
		}
	}
}

func checkWSOrigin(r *http.Request) bool {
	origin := strings.TrimSpace(r.Header.Get("Origin"))
	if origin == "" || origin == "null" || strings.HasPrefix(origin, "file://") {
		return true
	}
	lower := strings.ToLower(origin)
	return strings.HasPrefix(lower, "http://localhost:") ||
		strings.HasPrefix(lower, "http://127.0.0.1:") ||
		strings.HasPrefix(lower, "https://localhost:") ||
		strings.HasPrefix(lower, "https://127.0.0.1:") ||
		lower == "http://localhost" ||
		lower == "http://127.0.0.1"
}
