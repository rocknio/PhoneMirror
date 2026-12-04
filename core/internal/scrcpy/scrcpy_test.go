package scrcpy

import (
	"bytes"
	"context"
	"encoding/binary"
	"net"
	"strings"
	"sync"
	"testing"
	"time"
	"unicode/utf8"

	"github.com/phonemirror/core/internal/adb"
	"github.com/phonemirror/core/internal/clipboard"
	"github.com/phonemirror/core/internal/errs"
)

func TestH264SPSParsing(t *testing.T) {
	// Standard Baseline/High profile 1080x1920 H.264 SPS (High profile 0x64, constraints 0x00, level 4.0 0x28).
	// Encoded SPS RBSP: profile=100, constraints=0, level=40, sps_id=0, chroma=1, bit_depth_luma=0,
	// bit_depth_chroma=0, qpprime=0, scaling=0, log2_max_frame=0, poc=0, log2_max_poc=0, max_ref=1, gaps=0,
	// pic_width_in_mbs_minus1=67 (68*16=1088), pic_height_in_map_units_minus1=119 (120*16=1920),
	// frame_mbs_only=1, direct_8x8=1, frame_cropping=1 (left=0,right=4 -> 8px, top=0,bottom=0).
	// Real Annex-B 1080x1920 SPS + PPS vector:
	annexB := []byte{
		0x00, 0x00, 0x00, 0x01,
		0x67, 0x64, 0x00, 0x28, 0xAC, 0xD9, 0x40, 0x44, 0x07, 0x80, 0x22, 0x7E, 0x5C, 0x04, 0x40, 0x00, 0x00, 0x03, 0x00, 0x40, 0x00, 0x00, 0x0F, 0x03, 0xC6, 0x0C, 0x65, 0x80,
		0x00, 0x00, 0x00, 0x01,
		0x68, 0xEB, 0xE3, 0xCB, 0x22, 0xC0,
	}

	nalus := SplitAnnexBNALUs(annexB)
	if len(nalus) != 2 {
		t.Fatalf("expected 2 NALUs, got %d", len(nalus))
	}
	info := ParseCodecConfig("h264", annexB, 1080, 1920)
	if info.CodecString != "avc1.640028" {
		t.Fatalf("expected avc1.640028, got %q", info.CodecString)
	}
	if info.Width == 0 || info.Height == 0 {
		t.Fatalf("expected non-zero parsed dimensions, got %dx%d", info.Width, info.Height)
	}
}

func TestProtocolEncodeDecode(t *testing.T) {
	// Touch event wire length = 32 bytes
	touch := EncodeInjectTouchEvent(0, -1, 500, 800, 1080, 2400, 65535, 1, 1)
	if len(touch) != 32 || touch[0] != ControlMsgInjectTouchEvent {
		t.Fatalf("invalid touch frame len=%d type=%d", len(touch), touch[0])
	}
	if int64(binary.BigEndian.Uint64(touch[2:10])) != -1 {
		t.Fatalf("pointerID mismatch")
	}

	// Scroll event wire length = 21 bytes
	scroll := EncodeInjectScrollEvent(100, 200, 1080, 2400, 0.5, -1.0, 0)
	if len(scroll) != 21 || scroll[0] != ControlMsgInjectScrollEvent {
		t.Fatalf("invalid scroll frame len=%d", len(scroll))
	}

	// Set clipboard
	clip := EncodeSetClipboard(42, true, "中文")
	if clip[0] != ControlMsgSetClipboard || binary.BigEndian.Uint64(clip[1:9]) != 42 || clip[9] != 1 {
		t.Fatalf("invalid set clipboard encoding")
	}

	// UHID create / input / destroy
	uhidCreate := EncodeUHIDCreate(UHIDKeyboardID, "PhoneMirror")
	if uhidCreate[0] != ControlMsgUHIDCreate || binary.BigEndian.Uint16(uhidCreate[1:3]) != UHIDKeyboardID {
		t.Fatalf("invalid UHID_CREATE encoding")
	}
	uhidIn := EncodeUHIDInput(UHIDKeyboardID, []byte{0x02, 0, 0x04, 0, 0, 0, 0, 0})
	if len(uhidIn) != 13 || uhidIn[0] != ControlMsgUHIDInput {
		t.Fatalf("invalid UHID_INPUT encoding")
	}

	// Device message decode: ACK + CLIPBOARD
	var devStream bytes.Buffer
	devStream.WriteByte(DeviceMsgAckClipboard)
	var seqBuf [8]byte
	binary.BigEndian.PutUint64(seqBuf[:], 99)
	devStream.Write(seqBuf[:])
	devStream.WriteByte(DeviceMsgClipboard)
	var lenBuf [4]byte
	binary.BigEndian.PutUint32(lenBuf[:], uint32(len("hello")))
	devStream.Write(lenBuf[:])
	devStream.WriteString("hello")

	msg1, err := ReadDeviceMessage(&devStream)
	if err != nil || msg1.Type != DeviceMsgAckClipboard || msg1.Sequence != 99 {
		t.Fatalf("unexpected msg1: %+v err=%v", msg1, err)
	}
	msg2, err := ReadDeviceMessage(&devStream)
	if err != nil || msg2.Type != DeviceMsgClipboard || msg2.Text != "hello" {
		t.Fatalf("unexpected msg2: %+v err=%v", msg2, err)
	}
}

func TestDetectInputPermissionDenied(t *testing.T) {
	line := "[server] ERROR: java.lang.SecurityException: Injecting to another application requires INJECT_EVENTS permission"
	if !DetectInputPermissionDenied(line) {
		t.Fatalf("expected ROM INJECT_EVENTS SecurityException to be detected")
	}
	if DetectInputPermissionDenied("[server] INFO: Device: Xiaomi 14") {
		t.Fatalf("false positive on normal info line")
	}
}

func writeFakeMediaPacket(w net.Conn, pts uint64, isConfig, isKey bool, payload []byte) {
	var hdr [12]byte
	flags := pts & PacketPTSMask
	if isConfig {
		flags |= PacketFlagConfig
	}
	if isKey {
		flags |= PacketFlagKey
	}
	binary.BigEndian.PutUint64(hdr[0:8], flags)
	binary.BigEndian.PutUint32(hdr[8:12], uint32(len(payload)))
	_, _ = w.Write(hdr[:])
	_, _ = w.Write(payload)
}

func TestSessionStreamingReconnectAndScreenRestore(t *testing.T) {
	var mu sync.Mutex
	var controlWritten []byte
	var warnings []string
	var states []SessionState
	launchCount := 0

	coord := clipboard.NewCoordinator(nil)
	dev := adb.Device{
		Serial:         "XIAOMI_01",
		DeviceKey:      "XIAOMI_HW_01",
		State:          "device",
		Vendor:         "xiaomi",
		SDKInt:         34,
		Supported:      true,
		AudioSupported: true,
	}
	cfg := SessionConfig{
		Serial:        "XIAOMI_01",
		Preset:        "balanced",
		VideoCodec:    "h264",
		AudioEnabled:  true,
		ScreenOff:     true,
		StayAwake:     true,
		ClipboardSync: true,
		InputMode:     "hybrid",
	}

	sess := NewSession("sess_test", dev, cfg, "", "3.1", nil, coord, SessionCallbacks{
		OnStateChanged: func(_ string, _ string, st SessionState, _ string) {
			mu.Lock()
			states = append(states, st)
			mu.Unlock()
		},
		OnWarning: func(_ string, code, vendor, _ string) {
			mu.Lock()
			warnings = append(warnings, code+":"+vendor)
			mu.Unlock()
		},
	})
	sess.backoffDelays = []time.Duration{20 * time.Millisecond}

	sess.launcherFn = func(_ context.Context, opts LaunchOptions, onLog func(string)) (*RunningServer, error) {
		mu.Lock()
		launchCount++
		curLaunch := launchCount
		mu.Unlock()

		vClient, vServer := net.Pipe()
		aClient, aServer := net.Pipe()
		cClient, cServer := net.Pipe()

		// Capture control bytes sent by Session to scrcpy-server.
		go func() {
			buf := make([]byte, 512)
			for {
				n, err := cServer.Read(buf)
				if n > 0 {
					mu.Lock()
					controlWritten = append(controlWritten, buf[:n]...)
					mu.Unlock()
				}
				if err != nil {
					return
				}
			}
		}()

		// Feed video codec meta + config + IDR frame.
		go func() {
			var vMeta [12]byte
			binary.BigEndian.PutUint32(vMeta[0:4], CodecIDH264)
			binary.BigEndian.PutUint32(vMeta[4:8], 1080)
			binary.BigEndian.PutUint32(vMeta[8:12], 2400)
			_, _ = vServer.Write(vMeta[:])
			writeFakeMediaPacket(vServer, 0, true, false, []byte{0x00, 0x00, 0x00, 0x01, 0x67, 0x64, 0x00, 0x28})
			writeFakeMediaPacket(vServer, 1000, false, true, []byte{0x00, 0x00, 0x00, 0x01, 0x65, 0x88, 0x84})

			if curLaunch == 1 {
				// Simulate ROM security warning and a transient USB disconnect on first launch.
				onLog("[server] ERROR: SecurityException: Injecting requires INJECT_EVENTS permission")
				time.Sleep(40 * time.Millisecond)
				_ = vServer.Close()
				_ = cServer.Close()
				return
			}
			// Keep 2nd launch alive until closed by test.
			time.Sleep(2 * time.Second)
		}()

		// Simulate device declining audio capture on launch 1 -> graceful downgrade without stopping video.
		go func() {
			var aMeta [4]byte
			binary.BigEndian.PutUint32(aMeta[:], CodecIDErr)
			_, _ = aServer.Write(aMeta[:])
		}()

		return &RunningServer{
			SCID:        "12345678",
			DeviceName:  "Xiaomi 14",
			VideoConn:   vClient,
			AudioConn:   aClient,
			ControlConn: cClient,
		}, nil
	}

	sub := sess.Subscribe()
	defer sess.Unsubscribe(sub)

	if err := sess.Start(context.Background()); err != nil {
		t.Fatalf("session start failed: %v", err)
	}

	// Expect VideoConfig and Keyframe containing prepended SPS config bytes.
	select {
	case vFrame := <-sub.VideoCh:
		if !vFrame.IsKey || !bytes.Contains(vFrame.Data, []byte{0x67, 0x64, 0x00, 0x28}) {
			t.Fatalf("expected IDR frame with prepended Annex-B SPS config")
		}
	case <-time.After(2 * time.Second):
		t.Fatalf("timed out waiting for video frame")
	}

	// Wait for automatic reconnect to trigger launch 2.
	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		mu.Lock()
		lc := launchCount
		mu.Unlock()
		if lc >= 2 {
			break
		}
		time.Sleep(15 * time.Millisecond)
	}

	mu.Lock()
	lc := launchCount
	warnsCopy := append([]string(nil), warnings...)
	mu.Unlock()
	if lc < 2 {
		t.Fatalf("expected automatic reconnect to relaunch server, launchCount=%d", lc)
	}

	// Verify both ROM warning and audio fallback warning fired.
	foundROM := false
	foundAudio := false
	for _, w := range warnsCopy {
		if w == errs.WarnInputPermissionDenied+":xiaomi" {
			foundROM = true
		}
		if w == errs.WarnAudioUnavailable+":" {
			foundAudio = true
		}
	}
	if !foundROM || !foundAudio {
		t.Fatalf("expected ROM & audio warnings, got %v", warnsCopy)
	}

	// Test PING -> PONG uplink handling.
	ping := make([]byte, 10)
	ping[0] = CmdPing
	binary.BigEndian.PutUint64(ping[2:10], 123456789)
	pong, err := sess.HandleClientFrame(ping)
	if err != nil || len(pong) != 10 || pong[0] != FramePong || binary.BigEndian.Uint64(pong[2:10]) != 123456789 {
		t.Fatalf("unexpected pong: %x err=%v", pong, err)
	}

	// Close session and verify SET_DISPLAY_POWER(on=1) was sent to restore phone display.
	sess.Close()

	mu.Lock()
	written := append([]byte(nil), controlWritten...)
	mu.Unlock()
	if !bytes.Contains(written, []byte{ControlMsgSetDisplayPower, 0}) {
		t.Fatalf("expected SET_DISPLAY_POWER(off) to have been sent")
	}
	if !bytes.Contains(written, []byte{ControlMsgSetDisplayPower, 1}) {
		t.Fatalf("expected SET_DISPLAY_POWER(on) restore to have been sent on shutdown")
	}
}

func TestAndroid10AudioAutoDisabledAndAndroid9Rejected(t *testing.T) {
	dev10 := adb.Device{Serial: "A10", State: "device", SDKInt: 29, Supported: true, AudioSupported: false}
	s10 := NewSession("s10", dev10, SessionConfig{Serial: "A10", AudioEnabled: true}, "", "3.1", nil, nil, SessionCallbacks{})
	if s10.cfg.AudioEnabled {
		t.Fatalf("expected Android 10 session to automatically disable audio")
	}

	dev9 := adb.Device{Serial: "A9", State: "device", SDKInt: 28, Supported: false}
	s9 := NewSession("s9", dev9, SessionConfig{Serial: "A9"}, "", "3.1", nil, nil, SessionCallbacks{})
	err := s9.Start(context.Background())
	if err == nil || errs.AsAppError(err).Code != errs.CodeAndroidUnsupported {
		t.Fatalf("expected ERR_ANDROID_UNSUPPORTED for SDK 28, got %v", err)
	}
}

func TestBuildServerCommandClipboardAutosyncAndIsolatedJarPath(t *testing.T) {
	cmd := BuildServerCommand(LaunchOptions{
		ServerVersion: "3.1",
		VideoCodec:    "h264",
		MaxSize:       1920,
		MaxFps:        60,
		VideoBitRate:  8_000_000,
		AudioEnabled:  true,
		StayAwake:     true,
	}, "12ab34cd")
	if !strings.Contains(cmd, "clipboard_autosync=true") {
		t.Fatalf("expected clipboard_autosync=true for Device->Host sync (R1C-001), got %q", cmd)
	}
	if !strings.Contains(cmd, "CLASSPATH=/data/local/tmp/phonemirror-scrcpy-12ab34cd.jar") {
		t.Fatalf("expected isolated per-scid jar path (R1C-003), got %q", cmd)
	}
}

func TestUTF8SafeTruncationLimits(t *testing.T) {
	// Exceeding MaxClipboardTextBytes with 3-byte Chinese chars must remain valid UTF-8 and <= limit (R1C-006).
	huge := strings.Repeat("中", 100000) // 300,000 bytes
	clip := EncodeSetClipboard(1, false, huge)
	textLen := int(binary.BigEndian.Uint32(clip[10:14]))
	if textLen > MaxClipboardTextBytes || !utf8.Valid(clip[14:14+textLen]) {
		t.Fatalf("clipboard text invalid or exceeded limit: len=%d valid=%v", textLen, utf8.Valid(clip[14:14+textLen]))
	}

	// Exceeding MaxInjectTextBytes (300B)
	inj := EncodeInjectText(strings.Repeat("a", 400))
	injLen := int(binary.BigEndian.Uint32(inj[1:5]))
	if injLen != MaxInjectTextBytes {
		t.Fatalf("expected inject text truncated to %d, got %d", MaxInjectTextBytes, injLen)
	}

	// UHID name truncation preserves UTF-8 validity (R1C-019).
	uhid := EncodeUHIDCreate(UHIDKeyboardID, strings.Repeat("键", 60))
	nameLen := int(uhid[7])
	if nameLen > 127 || !utf8.Valid(uhid[8:8+nameLen]) {
		t.Fatalf("UHID name invalid UTF-8 or >127 bytes: len=%d", nameLen)
	}
}

func TestTouchActionButtonAndLateSubscriberGOPReplay(t *testing.T) {
	var mu sync.Mutex
	var ctrlPackets [][]byte

	dev := adb.Device{Serial: "DEV_TOUCH", State: "device", SDKInt: 34, Supported: true, AudioSupported: false}
	sess := NewSession("sess_gop", dev, SessionConfig{Serial: "DEV_TOUCH", AudioEnabled: false, StayAwake: true}, "", "3.1", nil, nil, SessionCallbacks{})

	vClient, vServer := net.Pipe()
	cClient, cServer := net.Pipe()
	go func() {
		buf := make([]byte, 256)
		for {
			n, err := cServer.Read(buf)
			if n > 0 {
				cp := append([]byte(nil), buf[:n]...)
				mu.Lock()
				ctrlPackets = append(ctrlPackets, cp)
				mu.Unlock()
			}
			if err != nil {
				return
			}
		}
	}()
	go func() {
		var meta [12]byte
		binary.BigEndian.PutUint32(meta[0:4], CodecIDH264)
		binary.BigEndian.PutUint32(meta[4:8], 1080)
		binary.BigEndian.PutUint32(meta[8:12], 2400)
		_, _ = vServer.Write(meta[:])
		writeFakeMediaPacket(vServer, 0, true, false, []byte{0x00, 0x00, 0x00, 0x01, 0x67, 0x64, 0x00, 0x28})
		writeFakeMediaPacket(vServer, 1000, false, true, []byte{0x00, 0x00, 0x00, 0x01, 0x65, 0xaa})
		writeFakeMediaPacket(vServer, 2000, false, false, []byte{0x00, 0x00, 0x00, 0x01, 0x41, 0xbb})
		time.Sleep(2 * time.Second)
	}()

	sess.SetLauncherForTest(func(_ context.Context, _ LaunchOptions, _ func(string)) (*RunningServer, error) {
		return &RunningServer{VideoConn: vClient, ControlConn: cClient}, nil
	})
	if err := sess.Start(context.Background()); err != nil {
		t.Fatal(err)
	}
	defer sess.Close()

	// Wait until initial IDR + P-frame have already been read & cached before ANY subscriber connects (R1C-005).
	time.Sleep(80 * time.Millisecond)

	// Late subscriber must immediately receive cached VIDEO_CONFIG + IDR + P-frame without waiting 10s!
	lateSub := sess.Subscribe()
	defer sess.Unsubscribe(lateSub)
	select {
	case f1 := <-lateSub.VideoCh:
		if !f1.IsKey {
			t.Fatalf("expected first replayed frame for late subscriber to be IDR keyframe")
		}
	case <-time.After(500 * time.Millisecond):
		t.Fatalf("late subscriber did not receive cached IDR keyframe immediately")
	}

	// Test non-mouse pinch finger touch (pointerId = 1) keeps actionButton=0 & buttons=0 (R1C-010).
	makeTouch := func(ptr int64) []byte {
		b := make([]byte, 28)
		b[0] = CmdTouchEvent
		b[1] = 0 // DOWN
		binary.BigEndian.PutUint64(b[2:10], uint64(ptr))
		binary.BigEndian.PutUint32(b[10:14], 500)
		binary.BigEndian.PutUint32(b[14:18], 800)
		binary.BigEndian.PutUint16(b[18:20], 1080)
		binary.BigEndian.PutUint16(b[20:22], 2400)
		binary.BigEndian.PutUint16(b[22:24], 65535)
		binary.BigEndian.PutUint32(b[24:28], 1)
		return b
	}
	if _, err := sess.HandleClientFrame(makeTouch(1)); err != nil {
		t.Fatal(err)
	}
	if _, err := sess.HandleClientFrame(makeTouch(-1)); err != nil {
		t.Fatal(err)
	}
	time.Sleep(30 * time.Millisecond)

	mu.Lock()
	var flat []byte
	for _, p := range ctrlPackets {
		flat = append(flat, p...)
	}
	mu.Unlock()
	if len(flat) < 64 {
		t.Fatalf("expected 2 touch control packets (64 bytes), got %d", len(flat))
	}
	// First 32B: pointerId=1 -> actionButton(24:28)=0, buttons(28:32)=0
	if binary.BigEndian.Uint32(flat[24:28]) != 0 || binary.BigEndian.Uint32(flat[28:32]) != 0 {
		t.Fatalf("expected non-mouse pointerId=1 to have actionButton=0 and buttons=0")
	}
	// Second 32B: pointerId=-1 -> actionButton(24:28)=1
	if binary.BigEndian.Uint32(flat[56:60]) != 1 {
		t.Fatalf("expected mouse pointerId=-1 DOWN to have actionButton=1")
	}

	// Test broadcastControl preserves critical VIDEO_CONFIG even when ControlCh is saturated (R1C-014).
	for i := 0; i < cap(lateSub.ControlCh)+5; i++ {
		sess.broadcastControl(encodeJSONFrame(FrameSessionStats, []byte(`{"fps":1}`)), false)
	}
	criticalFrame := encodeVideoConfigFrame(0, 1080, 2400, "avc1.640028", []byte{0, 0, 0, 1, 0x67})
	sess.broadcastControl(criticalFrame, true)
	foundCritical := false
	for len(lateSub.ControlCh) > 0 {
		msg := <-lateSub.ControlCh
		if len(msg) > 0 && msg[0] == FrameVideoConfig {
			foundCritical = true
		}
	}
	if !foundCritical {
		t.Fatalf("expected critical VIDEO_CONFIG frame to evict old entry and survive full ControlCh")
	}

	// Test ActionResetVideo (11) sends ControlMsgResetVideo (17) to scrcpy-server.
	if _, err := sess.HandleClientFrame([]byte{CmdAction, ActionResetVideo}); err != nil {
		t.Fatalf("ActionResetVideo failed: %v", err)
	}
	time.Sleep(30 * time.Millisecond)
	mu.Lock()
	var afterReset []byte
	for _, p := range ctrlPackets {
		afterReset = append(afterReset, p...)
	}
	mu.Unlock()
	if !bytes.Contains(afterReset, []byte{ControlMsgResetVideo}) {
		t.Fatalf("expected ControlMsgResetVideo (17) to be sent on ActionResetVideo")
	}

	// Test Patch(StayAwake) reports pendingRestartFields (R1C-012).
	newStay := false
	if err := sess.Patch(SessionPatch{StayAwake: &newStay}); err != nil {
		t.Fatal(err)
	}
	sum := sess.Summary()
	if len(sum.PendingRestartFields) != 1 || sum.PendingRestartFields[0] != "stayAwake" {
		t.Fatalf("expected pendingRestartFields=[stayAwake], got %+v", sum.PendingRestartFields)
	}
}

func TestHEVCMultiByteConstraintIndicatorFlags(t *testing.T) {
	// Build a minimal synthetic HEVC SPS NAL (nalType=33 -> byte0 = (33<<1) = 0x42, byte1 = 0x01)
	// with profile_space=0, tier=0 (L), profile_idc=1, compat=0x60000000 (rev=0x06),
	// 48-bit constraints = B0 00 80 00 00 00 (trailing zeros trimmed -> "B0.00.80"), level=120.
	nal := []byte{
		0x42, 0x01, // NAL header (type 33)
		0x01,                   // vps_id=0, max_sub_layers=0, temporal_nesting=1
		0x01,                   // profile_space=0, tier=0, profile_idc=1
		0x60, 0x00, 0x00, 0x00, // compat flags
		0xB0, 0x00, 0x80, 0x00, 0x00, 0x00, // 48-bit constraints
		0x78,       // level_idc = 120
		0x00, 0x00, // padding
	}
	info, ok := parseHEVCSPS(nal)
	if !ok {
		t.Fatalf("expected parseHEVCSPS ok")
	}
	if info.CodecString != "hvc1.1.6.L120.B0.00.80" {
		t.Fatalf("expected hvc1.1.6.L120.B0.00.80, got %q", info.CodecString)
	}
}

func TestSubscribeConcurrentWithVideoBroadcastStrictOrdering(t *testing.T) {
	dev := adb.Device{Serial: "DEV_RACE", State: "device", SDKInt: 34, Supported: true, AudioSupported: false}
	sess := NewSession("sess_order", dev, SessionConfig{Serial: "DEV_RACE", AudioEnabled: false}, "", "3.1", nil, nil, SessionCallbacks{})

	vClient, vServer := net.Pipe()
	cClient, cServer := net.Pipe()
	go func() {
		buf := make([]byte, 128)
		for {
			if _, err := cServer.Read(buf); err != nil {
				return
			}
		}
	}()

	// Emit a continuous stream of 120 frames (IDR every 30 frames) with strictly increasing PTS (1000..120000).
	streamDone := make(chan struct{})
	go func() {
		defer close(streamDone)
		var meta [12]byte
		binary.BigEndian.PutUint32(meta[0:4], CodecIDH264)
		binary.BigEndian.PutUint32(meta[4:8], 1080)
		binary.BigEndian.PutUint32(meta[8:12], 2400)
		_, _ = vServer.Write(meta[:])
		writeFakeMediaPacket(vServer, 0, true, false, []byte{0x00, 0x00, 0x00, 0x01, 0x67, 0x64, 0x00, 0x28})
		for i := uint64(1); i <= 90; i++ {
			isKey := (i-1)%30 == 0
			nal := byte(0x41)
			if isKey {
				nal = 0x65
			}
			writeFakeMediaPacket(vServer, i*1000, false, isKey, []byte{0x00, 0x00, 0x00, 0x01, nal, byte(i)})
			time.Sleep(1 * time.Millisecond)
		}
		time.Sleep(200 * time.Millisecond)
	}()

	sess.SetLauncherForTest(func(_ context.Context, _ LaunchOptions, _ func(string)) (*RunningServer, error) {
		return &RunningServer{VideoConn: vClient, ControlConn: cClient}, nil
	})
	if err := sess.Start(context.Background()); err != nil {
		t.Fatal(err)
	}
	defer sess.Close()

	// Subscribe multiple times mid-stream and verify each subscriber sees:
	// 1) first frame is IDR keyframe
	// 2) strictly contiguous, monotonically increasing PTS (+1000 per frame) with zero out-of-order or missing P-frames (R2C-001).
	for round := 0; round < 5; round++ {
		time.Sleep(12 * time.Millisecond)
		sub := sess.Subscribe()
		var ptsList []uint64
		deadline := time.After(60 * time.Millisecond)
	collect:
		for len(ptsList) < 12 {
			select {
			case f := <-sub.VideoCh:
				if len(ptsList) == 0 && !f.IsKey {
					t.Fatalf("round %d: first frame delivered to subscriber was not IDR keyframe", round)
				}
				pts := binary.BigEndian.Uint64(f.Data[2:10])
				ptsList = append(ptsList, pts)
			case <-deadline:
				break collect
			}
		}
		sess.Unsubscribe(sub)
		if len(ptsList) < 2 {
			continue
		}
		for i := 1; i < len(ptsList); i++ {
			if ptsList[i] != ptsList[i-1]+1000 {
				t.Fatalf("round %d: non-contiguous/out-of-order PTS sequence %v (index %d)", round, ptsList, i)
			}
		}
	}
	<-streamDone
}

func TestEncodeStartApp(t *testing.T) {
	// scrcpy v3.x wire format for TYPE_START_APP: [type=16][len:1][package UTF-8].
	msg := EncodeStartApp("+com.tencent.mm")
	want := append([]byte{ControlMsgStartApp, byte(len("com.tencent.mm"))}, []byte("com.tencent.mm")...)
	if !bytes.Equal(msg, want) {
		t.Fatalf("expected %x, got %x", want, msg)
	}

	// Bare package name (no "+" prefix) must encode identically.
	if !bytes.Equal(EncodeStartApp("com.tencent.mm"), want) {
		t.Fatalf("expected '+' prefix to be stripped")
	}

	// Overlong package names must stay within the 1-byte length field.
	long := strings.Repeat("a", 300)
	msg = EncodeStartApp(long)
	if len(msg) != 2+255 || msg[1] != 255 {
		t.Fatalf("expected truncation to 255 bytes, got len=%d lenByte=%d", len(msg), msg[1])
	}
}

func TestSessionSendsStartAppControlMessageOnEveryLaunch(t *testing.T) {
	var mu sync.Mutex
	var controlWritten []byte
	launchCount := 0

	coord := clipboard.NewCoordinator(nil)
	dev := adb.Device{
		Serial:         "XIAOMI_01",
		DeviceKey:      "XIAOMI_HW_01",
		State:          "device",
		Vendor:         "xiaomi",
		SDKInt:         34,
		Supported:      true,
		AudioSupported: true,
	}
	cfg := SessionConfig{
		Serial:         "XIAOMI_01",
		Preset:         "balanced",
		VideoCodec:     "h264",
		AudioEnabled:   false,
		ClipboardSync:  true,
		InputMode:      "hybrid",
		NewDisplaySpec: "720x1280/280",
		StartApp:       "+com.tencent.mm",
	}

	sess := NewSession("sess_startapp", dev, cfg, "", "3.3.4", nil, coord, SessionCallbacks{})
	sess.backoffDelays = []time.Duration{20 * time.Millisecond}

	startAppMsg := EncodeStartApp("+com.tencent.mm")
	countStartApp := func() int {
		mu.Lock()
		defer mu.Unlock()
		return bytes.Count(controlWritten, startAppMsg)
	}

	sess.launcherFn = func(_ context.Context, _ LaunchOptions, _ func(string)) (*RunningServer, error) {
		mu.Lock()
		launchCount++
		curLaunch := launchCount
		mu.Unlock()

		vClient, vServer := net.Pipe()
		cClient, cServer := net.Pipe()

		go func() {
			buf := make([]byte, 512)
			for {
				n, err := cServer.Read(buf)
				if n > 0 {
					mu.Lock()
					controlWritten = append(controlWritten, buf[:n]...)
					mu.Unlock()
				}
				if err != nil {
					return
				}
			}
		}()

		go func() {
			var vMeta [12]byte
			binary.BigEndian.PutUint32(vMeta[0:4], CodecIDH264)
			binary.BigEndian.PutUint32(vMeta[4:8], 720)
			binary.BigEndian.PutUint32(vMeta[8:12], 1280)
			_, _ = vServer.Write(vMeta[:])
			writeFakeMediaPacket(vServer, 0, true, false, []byte{0x00, 0x00, 0x00, 0x01, 0x67, 0x64, 0x00, 0x28})

			if curLaunch == 1 {
				// Drop the first launch so the session reconnects: START_APP must be re-sent on launch 2.
				time.Sleep(60 * time.Millisecond)
				_ = vServer.Close()
				_ = cServer.Close()
				return
			}
			time.Sleep(2 * time.Second)
		}()

		return &RunningServer{
			SCID:        "12345678",
			DeviceName:  "Xiaomi 14",
			VideoConn:   vClient,
			ControlConn: cClient,
		}, nil
	}

	sub := sess.Subscribe()
	defer sess.Unsubscribe(sub)

	if err := sess.Start(context.Background()); err != nil {
		t.Fatalf("session start failed: %v", err)
	}

	// First launch must send START_APP once streaming starts.
	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) && countStartApp() == 0 {
		time.Sleep(10 * time.Millisecond)
	}
	if countStartApp() == 0 {
		t.Fatalf("expected START_APP control message on first launch, got: %x", controlWritten)
	}

	// Wait for reconnect to launch 2 and re-send START_APP on the new virtual display.
	deadline = time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) && countStartApp() < 2 {
		time.Sleep(10 * time.Millisecond)
	}
	sess.Close()
	if countStartApp() < 2 {
		t.Fatalf("expected START_APP to be re-sent after reconnect, got %d occurrences: %x", countStartApp(), controlWritten)
	}
}
