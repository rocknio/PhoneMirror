package server

import (
	"net"
	"net/http"
	"time"

	"github.com/gorilla/websocket"
	"github.com/phonemirror/core/internal/errs"
)

func (s *AppServer) handleSessionStreamWS(w http.ResponseWriter, r *http.Request) {
	if !s.authenticateWS(r) {
		writeError(w, http.StatusUnauthorized, errs.CodeUnauthorized, "invalid or missing auth token", nil)
		return
	}

	sessionID := r.PathValue("id")
	sess, ok := s.getSession(sessionID)
	if !ok {
		writeError(w, http.StatusNotFound, errs.CodeNotFound, "mirror session not found", map[string]any{"sessionId": sessionID})
		return
	}

	conn, err := s.upgrader.Upgrade(w, r, nil)
	if err != nil {
		return
	}
	if tc, ok := conn.UnderlyingConn().(*net.TCPConn); ok {
		_ = tc.SetNoDelay(true)
	}
	defer conn.Close()

	sub := sess.Subscribe()
	defer sess.Unsubscribe(sub)

	// Immediate replies (e.g., PONG) share a prioritized control write path.
	replyCh := make(chan []byte, 16)
	readDone := make(chan struct{})

	go func() {
		defer close(readDone)
		conn.SetReadLimit(4 * 1024 * 1024)
		for {
			msgType, data, rErr := conn.ReadMessage()
			if rErr != nil {
				return
			}
			if msgType != websocket.BinaryMessage {
				continue
			}
			reply, _ := sess.HandleClientFrame(data)
			if len(reply) > 0 {
				select {
				case replyCh <- reply:
				default:
				}
			}
		}
	}()

	writeBinary := func(payload []byte) error {
		_ = conn.SetWriteDeadline(time.Now().Add(5 * time.Second))
		return conn.WriteMessage(websocket.BinaryMessage, payload)
	}

	pingTicker := time.NewTicker(25 * time.Second)
	defer pingTicker.Stop()

	for {
		// Prioritize control & config frames over video/audio frames so VideoDecoder config arrives before IDR frames.
		select {
		case <-readDone:
			return
		case msg := <-replyCh:
			if err := writeBinary(msg); err != nil {
				return
			}
			continue
		case msg := <-sub.ControlCh:
			if err := writeBinary(msg); err != nil {
				return
			}
			continue
		default:
		}

		select {
		case <-readDone:
			return
		case msg := <-replyCh:
			if err := writeBinary(msg); err != nil {
				return
			}
		case msg := <-sub.ControlCh:
			if err := writeBinary(msg); err != nil {
				return
			}
		case frame := <-sub.VideoCh:
			if err := writeBinary(frame.Data); err != nil {
				return
			}
		case audio := <-sub.AudioCh:
			if err := writeBinary(audio); err != nil {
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
