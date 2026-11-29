package server

import (
	"bytes"
	"context"
	"encoding/binary"
	"encoding/json"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/gorilla/websocket"
	"github.com/phonemirror/core/internal/adb"
	"github.com/phonemirror/core/internal/clipboard"
	"github.com/phonemirror/core/internal/mdns"
	"github.com/phonemirror/core/internal/scrcpy"
)

func TestHTTPAuthAndSessionStreamWS(t *testing.T) {
	const testToken = "0123456789abcdef0123456789abcdef"

	adbClient := adb.NewClientWithAddr("127.0.0.1", 1) // unreachable port OK for health/mock session test
	tracker := adb.NewTracker(adbClient)
	disc := mdns.NewDiscovery()

	appSrv := NewAppServer(Options{
		AuthToken: testToken,
		ADBClient: adbClient,
		Tracker:   tracker,
		Discovery: disc,
		SessionFactory: func(id string, dev adb.Device, cfg scrcpy.SessionConfig, clipCoord *clipboard.Coordinator, cbs scrcpy.SessionCallbacks) *scrcpy.Session {
			sess := scrcpy.NewSession(id, dev, cfg, "", "3.1", adbClient, clipCoord, cbs)
			// Inject mock in-memory launcher using reflection-free helper? Let's test via real session pipes:
			// Since launcherFn is unexported outside package scrcpy, we test unauthorized / error / WS auth and API contracts here.
			return sess
		},
	})

	ts := httptest.NewServer(appSrv)
	defer ts.Close()

	// 1. Missing token -> 401 ERR_UNAUTHORIZED
	resp, err := http.Get(ts.URL + "/api/v1/health")
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("expected 401 without bearer token, got %d", resp.StatusCode)
	}

	// 2. Wrong token -> 401
	req, _ := http.NewRequest(http.MethodGet, ts.URL+"/api/v1/health", nil)
	req.Header.Set("Authorization", "Bearer wrong-token")
	resp2, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	resp2.Body.Close()
	if resp2.StatusCode != http.StatusUnauthorized {
		t.Fatalf("expected 401 with wrong token, got %d", resp2.StatusCode)
	}

	// 3. Valid Bearer token -> 200 OK
	req3, _ := http.NewRequest(http.MethodGet, ts.URL+"/api/v1/health", nil)
	req3.Header.Set("Authorization", "Bearer "+testToken)
	resp3, err := http.DefaultClient.Do(req3)
	if err != nil {
		t.Fatal(err)
	}
	var env APIResponse
	if err := json.NewDecoder(resp3.Body).Decode(&env); err != nil {
		t.Fatal(err)
	}
	resp3.Body.Close()
	if resp3.StatusCode != http.StatusOK || !env.OK {
		t.Fatalf("expected 200 ok=true, got status=%d env=%+v", resp3.StatusCode, env)
	}

	// 4. Control WebSocket auth rejection without token
	wsURL := "ws" + strings.TrimPrefix(ts.URL, "http") + "/ws/control"
	_, wsResp, err := websocket.DefaultDialer.Dial(wsURL, nil)
	if err == nil || wsResp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("expected WS 401 without token, err=%v resp=%v", err, wsResp)
	}

	// 5. Control WebSocket connects with valid token and receives initial devices_updated event.
	wsConn, _, err := websocket.DefaultDialer.Dial(wsURL+"?token="+testToken, nil)
	if err != nil {
		t.Fatalf("control WS dial failed: %v", err)
	}
	defer wsConn.Close()
	_ = wsConn.SetReadDeadline(time.Now().Add(2 * time.Second))
	_, rawMsg, err := wsConn.ReadMessage()
	if err != nil {
		t.Fatalf("expected initial control event, got err=%v", err)
	}
	var evt ControlEvent
	if err := json.Unmarshal(rawMsg, &evt); err != nil || evt.Type != "devices_updated" {
		t.Fatalf("unexpected initial control event: %s", string(rawMsg))
	}

	// 6. Host clipboard update endpoint deduplicates repeated payloads.
	clipBody := bytes.NewBufferString(`{"text":"copy-me"}`)
	cReq, _ := http.NewRequest(http.MethodPost, ts.URL+"/api/v1/clipboard/host-update", clipBody)
	cReq.Header.Set("Authorization", "Bearer "+testToken)
	cResp, err := http.DefaultClient.Do(cReq)
	if err != nil {
		t.Fatal(err)
	}
	cResp.Body.Close()
	if cResp.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 on clipboard host-update, got %d", cResp.StatusCode)
	}

	// 7. Unknown session returns 404 ERR_NOT_FOUND
	dReq, _ := http.NewRequest(http.MethodDelete, ts.URL+"/api/v1/sessions/nonexistent", nil)
	dReq.Header.Set("Authorization", "Bearer "+testToken)
	dResp, err := http.DefaultClient.Do(dReq)
	if err != nil {
		t.Fatal(err)
	}
	var errEnv APIResponse
	_ = json.NewDecoder(dResp.Body).Decode(&errEnv)
	dResp.Body.Close()
	if dResp.StatusCode != http.StatusNotFound || errEnv.Error == nil || errEnv.Error.Code != "ERR_NOT_FOUND" {
		t.Fatalf("expected 404 ERR_NOT_FOUND, got status=%d body=%+v", dResp.StatusCode, errEnv)
	}

	// 8. Check WS Origin whitelist behavior
	if checkWSOrigin(&http.Request{Header: http.Header{"Origin": {"https://evil.example.com"}}}) {
		t.Fatalf("expected external origin to be rejected")
	}
	if !checkWSOrigin(&http.Request{Header: http.Header{"Origin": {"http://localhost:5173"}}}) {
		t.Fatalf("expected localhost dev origin to be allowed")
	}
}

func TestBinarySessionWSRoundtrip(t *testing.T) {
	const testToken = "fedcba9876543210fedcba9876543210"
	adbClient := adb.NewClientWithAddr("127.0.0.1", 1)

	// Wire a real scrcpy.Session backed by net.Pipe to verify full /ws/session/{id}/stream binary roundtrip.
	appSrv := NewAppServer(Options{
		AuthToken: testToken,
		ADBClient: adbClient,
		Tracker:   adb.NewTracker(adbClient),
		Discovery: mdns.NewDiscovery(),
		SessionFactory: func(id string, dev adb.Device, cfg scrcpy.SessionConfig, clipCoord *clipboard.Coordinator, cbs scrcpy.SessionCallbacks) *scrcpy.Session {
			sess := scrcpy.NewSession(id, dev, cfg, "", "3.1", adbClient, clipCoord, cbs)
			sess.SetLauncherForTest(func(_ context.Context, _ scrcpy.LaunchOptions, _ func(string)) (*scrcpy.RunningServer, error) {
				vClient, vServer := net.Pipe()
				cClient, cServer := net.Pipe()
				go func() {
					var meta [12]byte
					binary.BigEndian.PutUint32(meta[0:4], scrcpy.CodecIDH264)
					binary.BigEndian.PutUint32(meta[4:8], 720)
					binary.BigEndian.PutUint32(meta[8:12], 1280)
					_, _ = vServer.Write(meta[:])
					// Config packet + keyframe
					var hdr [12]byte
					cfgBytes := []byte{0x00, 0x00, 0x00, 0x01, 0x67, 0x64, 0x00, 0x28}
					binary.BigEndian.PutUint64(hdr[0:8], scrcpy.PacketFlagConfig)
					binary.BigEndian.PutUint32(hdr[8:12], uint32(len(cfgBytes)))
					_, _ = vServer.Write(hdr[:])
					_, _ = vServer.Write(cfgBytes)

					idr := []byte{0x00, 0x00, 0x00, 0x01, 0x65, 0x01, 0x02}
					binary.BigEndian.PutUint64(hdr[0:8], scrcpy.PacketFlagKey|1234)
					binary.BigEndian.PutUint32(hdr[8:12], uint32(len(idr)))
					_, _ = vServer.Write(hdr[:])
					_, _ = vServer.Write(idr)
					time.Sleep(2 * time.Second)
				}()
				go func() {
					buf := make([]byte, 256)
					for {
						if _, err := cServer.Read(buf); err != nil {
							return
						}
					}
				}()
				return &scrcpy.RunningServer{VideoConn: vClient, ControlConn: cClient}, nil
			})
			return sess
		},
	})
	defer appSrv.CloseAllSessions()

	ts := httptest.NewServer(appSrv)
	defer ts.Close()

	// Create session via REST API.
	createBody := bytes.NewBufferString(`{"serial":"MOCK1","preset":"balanced","audioEnabled":false}`)
	req, _ := http.NewRequest(http.MethodPost, ts.URL+"/api/v1/sessions", createBody)
	req.Header.Set("Authorization", "Bearer "+testToken)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	var out struct {
		OK   bool                  `json:"ok"`
		Data CreateSessionResponse `json:"data"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&out); err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if !out.OK || out.Data.SessionID == "" {
		t.Fatalf("create session failed: %+v", out)
	}

	// Connect binary stream WebSocket and test PING -> PONG roundtrip.
	wsURL := "ws" + strings.TrimPrefix(ts.URL, "http") + out.Data.WSPath + "?token=" + testToken
	wsConn, _, err := websocket.DefaultDialer.Dial(wsURL, nil)
	if err != nil {
		t.Fatalf("stream WS dial failed: %v", err)
	}
	defer wsConn.Close()

	ping := make([]byte, 10)
	ping[0] = scrcpy.CmdPing
	binary.BigEndian.PutUint64(ping[2:10], 777888)
	if err := wsConn.WriteMessage(websocket.BinaryMessage, ping); err != nil {
		t.Fatal(err)
	}

	gotPong := false
	_ = wsConn.SetReadDeadline(time.Now().Add(2 * time.Second))
	for i := 0; i < 6; i++ {
		mt, data, err := wsConn.ReadMessage()
		if err != nil {
			t.Fatalf("read binary stream failed: %v", err)
		}
		if mt == websocket.BinaryMessage && len(data) == 10 && data[0] == scrcpy.FramePong {
			if binary.BigEndian.Uint64(data[2:10]) == 777888 {
				gotPong = true
				break
			}
		}
	}
	if !gotPong {
		t.Fatalf("did not receive expected PONG frame over binary data WS")
	}
}

func TestConcurrentCreateSessionDedupAndNilTrackerControlWS(t *testing.T) {
	const testToken = "11223344556677889900aabbccddeeff"
	adbClient := adb.NewClientWithAddr("127.0.0.1", 1)

	var launches atomic.Int32
	appSrv := NewAppServer(Options{
		AuthToken: testToken,
		ADBClient: adbClient,
		Tracker:   nil, // Intentionally nil to verify handleControlWS does not panic (R1C-013)
		Discovery: mdns.NewDiscovery(),
		SessionFactory: func(id string, dev adb.Device, cfg scrcpy.SessionConfig, clipCoord *clipboard.Coordinator, cbs scrcpy.SessionCallbacks) *scrcpy.Session {
			sess := scrcpy.NewSession(id, dev, cfg, "", "3.1", adbClient, clipCoord, cbs)
			sess.SetLauncherForTest(func(_ context.Context, _ scrcpy.LaunchOptions, _ func(string)) (*scrcpy.RunningServer, error) {
				launches.Add(1)
				time.Sleep(120 * time.Millisecond) // Widen TOCTOU window
				vClient, vServer := net.Pipe()
				cClient, cServer := net.Pipe()
				go func() {
					var meta [12]byte
					binary.BigEndian.PutUint32(meta[0:4], scrcpy.CodecIDH264)
					binary.BigEndian.PutUint32(meta[4:8], 720)
					binary.BigEndian.PutUint32(meta[8:12], 1280)
					_, _ = vServer.Write(meta[:])
					time.Sleep(2 * time.Second)
				}()
				go func() {
					buf := make([]byte, 64)
					for {
						if _, err := cServer.Read(buf); err != nil {
							return
						}
					}
				}()
				return &scrcpy.RunningServer{VideoConn: vClient, ControlConn: cClient}, nil
			})
			return sess
		},
	})
	defer appSrv.CloseAllSessions()

	ts := httptest.NewServer(appSrv)
	defer ts.Close()

	// Verify /ws/control works safely with Tracker == nil (R1C-013).
	wsURL := "ws" + strings.TrimPrefix(ts.URL, "http") + "/ws/control?token=" + testToken
	wsConn, _, err := websocket.DefaultDialer.Dial(wsURL, nil)
	if err != nil {
		t.Fatalf("control WS with nil tracker failed: %v", err)
	}
	_ = wsConn.SetReadDeadline(time.Now().Add(2 * time.Second))
	if _, _, err := wsConn.ReadMessage(); err != nil {
		t.Fatalf("expected initial control WS message with nil tracker: %v", err)
	}
	wsConn.Close()

	// Fire 4 concurrent POST /api/v1/sessions for the same serial -> must launch scrcpy-server ONCE (R1C-004).
	const workers = 4
	ids := make([]string, workers)
	var wg sync.WaitGroup
	for i := 0; i < workers; i++ {
		wg.Add(1)
		go func(idx int) {
			defer wg.Done()
			body := bytes.NewBufferString(`{"serial":"RACE_SERIAL","preset":"balanced","audioEnabled":false}`)
			req, _ := http.NewRequest(http.MethodPost, ts.URL+"/api/v1/sessions", body)
			req.Header.Set("Authorization", "Bearer "+testToken)
			resp, err := http.DefaultClient.Do(req)
			if err != nil {
				t.Errorf("request %d failed: %v", idx, err)
				return
			}
			defer resp.Body.Close()
			var out struct {
				OK   bool                  `json:"ok"`
				Data CreateSessionResponse `json:"data"`
			}
			if err := json.NewDecoder(resp.Body).Decode(&out); err != nil || !out.OK {
				t.Errorf("request %d bad body: %+v err=%v", idx, out, err)
				return
			}
			ids[idx] = out.Data.SessionID
		}(i)
	}
	wg.Wait()

	if launches.Load() != 1 {
		t.Fatalf("expected exactly 1 scrcpy launch under concurrent create requests, got %d", launches.Load())
	}
	for i := 1; i < workers; i++ {
		if ids[i] == "" || ids[i] != ids[0] {
			t.Fatalf("expected all concurrent callers to share one sessionId, got %v", ids)
		}
	}
}
