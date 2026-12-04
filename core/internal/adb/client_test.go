package adb

import (
	"bytes"
	"context"
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/phonemirror/core/internal/errs"
)

// mockADBServer simulates an ADB daemon over TCP on 127.0.0.1:<ephemeral>.
type mockADBServer struct {
	ln       net.Listener
	mu       sync.Mutex
	hostFn   func(cmd string, conn net.Conn)
	deviceFn func(serial, service string, conn net.Conn)
	received []string
}

func startMockADBServer(t *testing.T) *mockADBServer {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("listen mock adb: %v", err)
	}
	m := &mockADBServer{ln: ln}
	go m.serve()
	t.Cleanup(func() { _ = ln.Close() })
	return m
}

func (m *mockADBServer) port() int {
	return m.ln.Addr().(*net.TCPAddr).Port
}

func (m *mockADBServer) serve() {
	for {
		conn, err := m.ln.Accept()
		if err != nil {
			return
		}
		go m.handleConn(conn)
	}
}

func (m *mockADBServer) handleConn(conn net.Conn) {
	defer conn.Close()
	cmd, err := ReadLengthPrefixed(conn)
	if err != nil {
		return
	}
	m.mu.Lock()
	m.received = append(m.received, cmd)
	hostFn := m.hostFn
	devFn := m.deviceFn
	m.mu.Unlock()

	if strings.HasPrefix(cmd, "host:transport:") {
		serial := strings.TrimPrefix(cmd, "host:transport:")
		if serial == "UNAUTH_DEV" {
			writeMockFail(conn, "device unauthorized.")
			return
		}
		if serial == "OFFLINE_DEV" {
			writeMockFail(conn, "device offline")
			return
		}
		_, _ = io.WriteString(conn, "OKAY")
		svc, err := ReadLengthPrefixed(conn)
		if err != nil {
			return
		}
		m.mu.Lock()
		m.received = append(m.received, serial+"|"+svc)
		m.mu.Unlock()
		if devFn != nil {
			devFn(serial, svc, conn)
			return
		}
		_, _ = io.WriteString(conn, "OKAY")
		return
	}

	if hostFn != nil {
		hostFn(cmd, conn)
		return
	}
	_, _ = io.WriteString(conn, "OKAY")
}

func writeMockOKWithPayload(w io.Writer, payload string) {
	_, _ = fmt.Fprintf(w, "OKAY%04x%s", len(payload), payload)
}

func writeMockFail(w io.Writer, reason string) {
	_, _ = fmt.Fprintf(w, "FAIL%04x%s", len(reason), reason)
}

func TestHostVersionAndZeroIntrusionReuse(t *testing.T) {
	srv := startMockADBServer(t)
	srv.hostFn = func(cmd string, conn net.Conn) {
		if cmd == "host:version" {
			writeMockOKWithPayload(conn, "0029") // 41
			return
		}
		writeMockFail(conn, "unexpected command")
	}

	client := NewClientWithAddr("127.0.0.1", srv.port())
	client.source = "none"
	st, err := client.EnsureDaemon(context.Background())
	if err != nil {
		t.Fatalf("EnsureDaemon failed: %v", err)
	}
	if !st.Connected || st.Source != "existing" || st.Version != 41 {
		t.Fatalf("unexpected daemon status: %+v", st)
	}
}

func TestParseTrackDevicesAndProbeMeta(t *testing.T) {
	raw := strings.Join([]string{
		"R58M1234567            device usb:1-1 product:dm1q model:SM_S9110 device:dm1q transport_id:1",
		"192.168.1.42:5555      device product:houji model:23127PN0CC transport_id:2",
		"UNAUTH_DEV             unauthorized transport_id:3",
		"adb-9PH67DKVXKJRFEMN-rITtU5 (2)._adb-tls-connect._tcp device product:malachite model:24090RA29C device:malachite transport_id:4",
	}, "\n")

	devs := ParseTrackDevicesOutput(raw)
	if len(devs) != 4 {
		t.Fatalf("expected 4 devices, got %d", len(devs))
	}
	if devs[0].ConnectionType != "usb" || devs[0].Model != "SM S9110" {
		t.Fatalf("unexpected usb device parsed: %+v", devs[0])
	}
	if devs[1].ConnectionType != "wifi" || devs[1].IPAddress != "192.168.1.42" {
		t.Fatalf("unexpected wifi device parsed: %+v", devs[1])
	}
	if devs[2].State != "unauthorized" {
		t.Fatalf("expected unauthorized state, got %+v", devs[2])
	}
	if devs[3].Serial != "adb-9PH67DKVXKJRFEMN-rITtU5 (2)._adb-tls-connect._tcp" || devs[3].State != "device" || devs[3].ConnectionType != "wifi" || devs[3].Model != "24090RA29C" || !devs[3].AudioSupported {
		t.Fatalf("unexpected spaced mDNS wireless serial parsed: %+v", devs[3])
	}

	probeRaw := strings.Join([]string{
		"Xiaomi",
		"Redmi",
		"23127PN0CC",
		"14",
		"34",
		"REALSERIAL999",
		"Physical size: 1200x2670\nOverride size: 1080x2400",
		"Physical density: 420\nOverride density: 460",
		"1.1.1.1 via 192.168.1.1 dev wlan0 src 192.168.1.88 uid 2000",
		"Redmi Note 14 Pro",
	}, "\n__PM_SEP__\n")
	meta := parseProbeOutput("192.168.1.88:5555", probeRaw)
	if meta.deviceKey != "REALSERIAL999" || meta.vendor != "xiaomi" || meta.sdkInt != 34 || meta.marketName != "Redmi Note 14 Pro" {
		t.Fatalf("unexpected probe meta: %+v", meta)
	}
	if meta.width != 1080 || meta.height != 2400 || meta.ipAddress != "192.168.1.88" {
		t.Fatalf("unexpected resolution/ip: %+v", meta)
	}
	// An explicit display-size override also changes the effective density, so it wins over the physical one.
	if meta.densityDpi != 460 {
		t.Fatalf("expected override density 460, got %+v", meta)
	}
}

func TestParseProbeOutputDensityFallbacks(t *testing.T) {
	// Only a physical density is reported.
	physical := parseProbeOutput("DEV1", strings.Join([]string{
		"Xiaomi", "Redmi", "24090RA29C", "16", "36", "DEV1",
		"Physical size: 1220x2712",
		"Physical density: 480",
		"", "", "", "", "", "",
	}, "__PM_SEP__"))
	if physical.densityDpi != 480 {
		t.Fatalf("expected physical density 480, got %+v", physical)
	}

	// `wm density` failed entirely: density stays unknown instead of guessing.
	unknown := parseProbeOutput("DEV1", strings.Join([]string{
		"Xiaomi", "Redmi", "24090RA29C", "16", "36", "DEV1",
		"Physical size: 1220x2712",
		"Error: failed to read density",
		"", "", "", "", "", "",
	}, "__PM_SEP__"))
	if unknown.densityDpi != 0 || unknown.width != 1220 || unknown.height != 2712 {
		t.Fatalf("expected unknown density with size intact, got %+v", unknown)
	}
}

func TestUnauthorizedAndOfflineClassification(t *testing.T) {
	srv := startMockADBServer(t)
	client := NewClientWithAddr("127.0.0.1", srv.port())

	_, err := client.OpenTransport(context.Background(), "UNAUTH_DEV")
	var ae *errs.AppError
	if !errors.As(err, &ae) || ae.Code != errs.CodeDeviceUnauthorized {
		t.Fatalf("expected ERR_DEVICE_UNAUTHORIZED, got %v", err)
	}

	_, err = client.OpenTransport(context.Background(), "OFFLINE_DEV")
	if !errors.As(err, &ae) || ae.Code != errs.CodeDeviceOffline {
		t.Fatalf("expected ERR_DEVICE_OFFLINE, got %v", err)
	}
}

func TestWirelessPairAndConnect(t *testing.T) {
	srv := startMockADBServer(t)
	srv.hostFn = func(cmd string, conn net.Conn) {
		switch {
		case cmd == "host:pair:123456:192.168.1.50:37123":
			writeMockOKWithPayload(conn, "Successfully paired to 192.168.1.50:37123 [guid=adb-abc]")
		case cmd == "host:pair:000000:192.168.1.50:37123":
			writeMockOKWithPayload(conn, "Failed: Wrong password or connection was dropped.")
		case cmd == "host:connect:192.168.1.50:41234":
			writeMockOKWithPayload(conn, "connected to 192.168.1.50:41234")
		default:
			writeMockFail(conn, "unknown host cmd "+cmd)
		}
	}

	client := NewClientWithAddr("127.0.0.1", srv.port())
	addr, err := client.PairWireless(context.Background(), "192.168.1.50:37123", "123456", "192.168.1.50:41234")
	if err != nil || addr != "192.168.1.50:41234" {
		t.Fatalf("expected pair+connect success, got addr=%q err=%v", addr, err)
	}

	_, err = client.PairWireless(context.Background(), "192.168.1.50:37123", "000000", "")
	var ae *errs.AppError
	if !errors.As(err, &ae) || ae.Code != errs.CodeWirelessPairFailed {
		t.Fatalf("expected ERR_WIRELESS_PAIR_FAILED, got %v", err)
	}
}

func TestSyncPushInstallAPKAndScreenshot(t *testing.T) {
	srv := startMockADBServer(t)
	var pushedData bytes.Buffer
	var pushedSpec string
	var scannedCmd string
	var cleanedTemp bool

	srv.deviceFn = func(serial, service string, conn net.Conn) {
		switch {
		case service == "sync:":
			_, _ = io.WriteString(conn, "OKAY")
			cmd, arg, err := readSyncHeader(conn)
			if err != nil || cmd != "SEND" {
				return
			}
			spec := make([]byte, arg)
			_, _ = io.ReadFull(conn, spec)
			pushedSpec = string(spec)
			for {
				id, n, err := readSyncHeader(conn)
				if err != nil {
					return
				}
				if id == "DATA" {
					chunk := make([]byte, n)
					_, _ = io.ReadFull(conn, chunk)
					pushedData.Write(chunk)
				} else if id == "DONE" {
					_ = writeSyncHeader(conn, "OKAY", 0)
					return
				}
			}
		case strings.HasPrefix(service, "shell:pm install -r -t"):
			_, _ = io.WriteString(conn, "OKAY")
			_, _ = io.WriteString(conn, "Success\n")
		case strings.HasPrefix(service, "shell:rm -f"):
			cleanedTemp = true
			_, _ = io.WriteString(conn, "OKAY")
		case strings.HasPrefix(service, "shell:am broadcast"):
			scannedCmd = service
			_, _ = io.WriteString(conn, "OKAY")
		case service == "exec:screencap -p":
			_, _ = io.WriteString(conn, "OKAY")
			_, _ = conn.Write(append(append([]byte(nil), pngSignature...), []byte("IHDRdummy")...))
		default:
			_, _ = io.WriteString(conn, "OKAY")
		}
	}

	client := NewClientWithAddr("127.0.0.1", srv.port())

	// Create temporary fake APK file.
	tmpDir := t.TempDir()
	apkPath := filepath.Join(tmpDir, "demo.apk")
	if err := os.WriteFile(apkPath, []byte("PK\x03\x04fakeapkcontent"), 0o644); err != nil {
		t.Fatal(err)
	}

	var stages []string
	if err := client.InstallAPK(context.Background(), "DEV1", apkPath, func(pct int, stage string) {
		stages = append(stages, stage+":"+strconv.Itoa(pct))
	}); err != nil {
		t.Fatalf("InstallAPK failed: %v", err)
	}
	if !cleanedTemp {
		t.Fatalf("expected temp apk cleanup rm -f to be invoked")
	}
	if pushedData.String() != "PK\x03\x04fakeapkcontent" || !strings.Contains(pushedSpec, "/data/local/tmp/phonemirror_") {
		t.Fatalf("unexpected pushed payload=%q spec=%q", pushedData.String(), pushedSpec)
	}
	if len(stages) == 0 {
		t.Fatalf("expected progress callbacks during APK install")
	}

	// Media scan POSIX escaping check (filename containing single quote and space).
	if err := client.ScanMediaFiles(context.Background(), "DEV1", []string{"/sdcard/Download/my photo's.png"}); err != nil {
		t.Fatalf("ScanMediaFiles failed: %v", err)
	}
	if !strings.Contains(scannedCmd, `'file:///sdcard/Download/my photo'\''s.png'`) {
		t.Fatalf("expected strict POSIX quoting in media scan command, got %q", scannedCmd)
	}

	// Lossless PNG screenshot check.
	png, err := client.Screenshot(context.Background(), "DEV1")
	if err != nil {
		t.Fatalf("Screenshot failed: %v", err)
	}
	if !bytes.HasPrefix(png, pngSignature) {
		t.Fatalf("expected valid PNG header")
	}
}

func TestTrackerRefreshNow(t *testing.T) {
	srv := startMockADBServer(t)
	srv.hostFn = func(cmd string, conn net.Conn) {
		if cmd == "host:devices-l" {
			writeMockOKWithPayload(conn, "SER123 device model:Pixel_8 transport_id:1\n")
			return
		}
		writeMockFail(conn, "unexpected")
	}
	srv.deviceFn = func(serial, service string, conn net.Conn) {
		_, _ = io.WriteString(conn, "OKAY")
		_, _ = io.WriteString(conn, strings.Join([]string{
			"Google", "google", "Pixel 8", "15", "35", "HW_SERIAL_8",
			"Physical size: 1080x2400",
			"1.1.1.1 dev wlan0 src 10.0.0.9",
		}, "\n__PM_SEP__\n"))
	}

	client := NewClientWithAddr("127.0.0.1", srv.port())
	tracker := NewTracker(client)

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	list, err := tracker.RefreshNow(ctx)
	if err != nil {
		t.Fatalf("RefreshNow failed: %v", err)
	}
	if len(list) != 1 || list[0].DeviceKey != "HW_SERIAL_8" || !list[0].AudioSupported || !list[0].Supported {
		t.Fatalf("unexpected device list: %+v", list)
	}
	// Verify binary sync header helper roundtrip as well.
	var buf bytes.Buffer
	_ = writeSyncHeader(&buf, "STAT", 42)
	if binary.LittleEndian.Uint32(buf.Bytes()[4:8]) != 42 {
		t.Fatalf("bad sync header encoding")
	}
}

func TestHostQueryHexPrefixPayloadNotCorrupted(t *testing.T) {
	srv := startMockADBServer(t)
	srv.hostFn = func(cmd string, conn net.Conn) {
		switch cmd {
		case "host:connect:192.168.1.9:5555":
			// Response payload begins with 4 hex digits ("dead") to verify no lossy Peek/Discard corruption (R1C-007).
			writeMockOKWithPayload(conn, "deadbeef connected to 192.168.1.9:5555")
		default:
			writeMockFail(conn, "unexpected "+cmd)
		}
	}
	client := NewClientWithAddr("127.0.0.1", srv.port())
	resp, err := client.HostQuery(context.Background(), "host:connect:192.168.1.9:5555")
	if err != nil {
		t.Fatalf("HostQuery failed: %v", err)
	}
	if resp != "deadbeef connected to 192.168.1.9:5555" {
		t.Fatalf("expected intact response, got %q", resp)
	}
}

func TestPreferredWiFiIPIgnoresVPNAndValidatesWirelessInputs(t *testing.T) {
	// Simulate phone with active VPN (tun0 -> 10.99.0.2) AND Wi-Fi (wlan0 -> 192.168.50.18).
	raw := "2: wlan0: <BROADCAST,MULTICAST,UP>\n    inet 192.168.50.18/24 brd 192.168.50.255 scope global wlan0\n" +
		"__PM_IP_FALLBACK__\n" +
		"1.1.1.1 via 10.99.0.1 dev tun0 src 10.99.0.2 uid 2000\n"
	if ip := extractPreferredWiFiIP(raw); ip != "192.168.50.18" {
		t.Fatalf("expected wlan0 IP 192.168.50.18 over VPN tun0 IP, got %q", ip)
	}

	// Input validation rejects colon injection in pair code and invalid ports (R1C-009).
	client := NewClientWithAddr("127.0.0.1", 1)
	if _, err := client.PairWireless(context.Background(), "192.168.1.10:37123", "123:456", ""); err == nil {
		t.Fatalf("expected error for colon in pairCode")
	}
	if _, err := client.ConnectWireless(context.Background(), "192.168.1.10:99999"); err == nil {
		t.Fatalf("expected error for out-of-range port")
	}
}

func TestStatFileRespectsContextCancelAndPathLimit(t *testing.T) {
	srv := startMockADBServer(t)
	srv.deviceFn = func(serial, service string, conn net.Conn) {
		if service == "sync:" {
			_, _ = io.WriteString(conn, "OKAY")
			// Intentionally stall without replying to STAT to verify ctx cancellation unblocks StatFile (R1C-008).
			time.Sleep(5 * time.Second)
		}
	}
	client := NewClientWithAddr("127.0.0.1", srv.port())

	// Oversized path rejected immediately.
	if _, err := client.StatFile(context.Background(), "DEV1", "/"+strings.Repeat("a", 1100)); err == nil {
		t.Fatalf("expected error for >1024B remote path")
	}

	ctx, cancel := context.WithTimeout(context.Background(), 120*time.Millisecond)
	defer cancel()
	start := time.Now()
	_, err := client.StatFile(ctx, "DEV1", "/data/local/tmp/test.jar")
	if err == nil || time.Since(start) > time.Second {
		t.Fatalf("expected StatFile to abort quickly on ctx timeout, err=%v elapsed=%v", err, time.Since(start))
	}
}

func TestDisconnectWirelessSupportsMDNSSerialAndChecksErrors(t *testing.T) {
	srv := startMockADBServer(t)
	var seenCmds []string
	srv.hostFn = func(cmd string, conn net.Conn) {
		seenCmds = append(seenCmds, cmd)
		switch cmd {
		case "host:disconnect:adb-R58M123-AbCd._adb-tls-connect._tcp":
			writeMockOKWithPayload(conn, "disconnected adb-R58M123-AbCd._adb-tls-connect._tcp")
		case "host:disconnect:192.168.1.99:5555":
			writeMockOKWithPayload(conn, "error: no such device '192.168.1.99:5555'")
		default:
			writeMockFail(conn, "unexpected "+cmd)
		}
	}

	client := NewClientWithAddr("127.0.0.1", srv.port())

	// mDNS serial must be forwarded verbatim without appending :5555 (R2C-002).
	if err := client.DisconnectWireless(context.Background(), "adb-R58M123-AbCd._adb-tls-connect._tcp"); err != nil {
		t.Fatalf("expected mDNS wireless disconnect to succeed, got %v", err)
	}

	// ADB "error: no such device" response must return an error, not silent success.
	err := client.DisconnectWireless(context.Background(), "192.168.1.99")
	if err == nil || errs.AsAppError(err).Code != errs.CodeWirelessConnectFailed {
		t.Fatalf("expected ERR_WIRELESS_CONNECT_FAILED for missing device, got %v", err)
	}
}

func TestDeduplicateDevicesMergesSamePhysicalPhone(t *testing.T) {
	// Same phone connected via two Wi-Fi transports (ip:port + mDNS) and one USB transport.
	raw := []Device{
		{Serial: "adb-9PH67-xyz (2)._adb-tls-connect._tcp", DeviceKey: "9PH67", State: "device", ConnectionType: "wifi", Brand: "Redmi", MarketName: "Redmi Note 14 Pro"},
		{Serial: "192.168.0.110:38259", DeviceKey: "9PH67", State: "device", ConnectionType: "wifi", IPAddress: "192.168.0.110"},
	}
	mergedWifi := DeduplicateDevices(raw)
	if len(mergedWifi) != 1 {
		t.Fatalf("expected 1 merged device, got %d: %+v", len(mergedWifi), mergedWifi)
	}
	if mergedWifi[0].Serial != "192.168.0.110:38259" {
		t.Fatalf("expected ip:port transport preferred over mDNS alias, got %q", mergedWifi[0].Serial)
	}
	if len(mergedWifi[0].WirelessSerials) != 2 || mergedWifi[0].MarketName != "Redmi Note 14 Pro" {
		t.Fatalf("expected 2 wirelessSerials and backfilled marketName, got %+v", mergedWifi[0])
	}

	// Adding USB transport for the same phone makes USB primary while preserving both connectionTypes.
	withUSB := append(raw, Device{Serial: "9PH67", DeviceKey: "9PH67", State: "device", ConnectionType: "usb"})
	mergedAll := DeduplicateDevices(withUSB)
	if len(mergedAll) != 1 || mergedAll[0].ConnectionType != "usb" || len(mergedAll[0].ConnectionTypes) != 2 {
		t.Fatalf("expected USB primary with [usb, wifi] connectionTypes, got %+v", mergedAll)
	}
}

func TestSyncListDirAndPullPaths(t *testing.T) {
	srv := startMockADBServer(t)

	writeDent := func(w io.Writer, mode, size, mtime uint32, name string) {
		var hdr [20]byte
		copy(hdr[0:4], "DENT")
		binary.LittleEndian.PutUint32(hdr[4:8], mode)
		binary.LittleEndian.PutUint32(hdr[8:12], size)
		binary.LittleEndian.PutUint32(hdr[12:16], mtime)
		binary.LittleEndian.PutUint32(hdr[16:20], uint32(len(name)))
		_, _ = w.Write(hdr[:])
		_, _ = io.WriteString(w, name)
	}
	writeListDone := func(w io.Writer) {
		var done [20]byte
		copy(done[0:4], "DONE")
		_, _ = w.Write(done[:])
	}

	srv.deviceFn = func(serial, service string, conn net.Conn) {
		if service != "sync:" {
			_, _ = io.WriteString(conn, "OKAY")
			return
		}
		_, _ = io.WriteString(conn, "OKAY")
		cmd, arg, err := readSyncHeader(conn)
		if err != nil {
			return
		}
		pBuf := make([]byte, arg)
		_, _ = io.ReadFull(conn, pBuf)
		reqPath := string(pBuf)

		switch cmd {
		case "LIST":
			if reqPath == "/sdcard/Download" {
				writeDent(conn, posixModeDir|0o755, 0, 1000, "sub")
				writeDent(conn, 0o100644, 11, 2000, "report.txt")
				writeListDone(conn)
			} else if reqPath == "/sdcard/Download/sub" {
				writeDent(conn, 0o100644, 5, 1500, "a.bin")
				writeListDone(conn)
			} else {
				writeListDone(conn)
			}
		case "STAT":
			var resp [16]byte
			copy(resp[0:4], "STAT")
			switch reqPath {
			case "/sdcard/Download/sub":
				binary.LittleEndian.PutUint32(resp[4:8], posixModeDir|0o755)
			case "/sdcard/Download/report.txt":
				binary.LittleEndian.PutUint32(resp[4:8], 0o100644)
				binary.LittleEndian.PutUint32(resp[8:12], 11)
			case "/sdcard/Download/sub/a.bin":
				binary.LittleEndian.PutUint32(resp[4:8], 0o100644)
				binary.LittleEndian.PutUint32(resp[8:12], 5)
			}
			_, _ = conn.Write(resp[:])
		case "RECV":
			payload := "hello world"
			if reqPath == "/sdcard/Download/sub/a.bin" {
				payload = "12345"
			}
			_ = writeSyncHeader(conn, "DATA", uint32(len(payload)))
			_, _ = io.WriteString(conn, payload)
			_ = writeSyncHeader(conn, "DONE", 0)
		}
	}

	client := NewClientWithAddr("127.0.0.1", srv.port())
	entries, err := client.ListDir(context.Background(), "DEV1", "/sdcard/Download")
	if err != nil {
		t.Fatalf("ListDir failed: %v", err)
	}
	if len(entries) != 2 || !entries[0].IsDir || entries[0].Name != "sub" || entries[1].Name != "report.txt" {
		t.Fatalf("unexpected LIST entries: %+v", entries)
	}

	outDir := t.TempDir()
	saved, err := client.PullPaths(context.Background(), "DEV1", []string{"/sdcard/Download/report.txt", "/sdcard/Download/sub"}, outDir, nil)
	if err != nil {
		t.Fatalf("PullPaths failed: %v", err)
	}
	if len(saved) != 2 {
		t.Fatalf("expected 2 saved top-level targets, got %v", saved)
	}
	got1, err := os.ReadFile(filepath.Join(outDir, "report.txt"))
	if err != nil || string(got1) != "hello world" {
		t.Fatalf("unexpected pulled file content: %q err=%v", string(got1), err)
	}
	got2, err := os.ReadFile(filepath.Join(outDir, "sub", "a.bin"))
	if err != nil || string(got2) != "12345" {
		t.Fatalf("unexpected pulled nested file content: %q err=%v", string(got2), err)
	}
}

func TestMakeDirAndDeletePathsSafety(t *testing.T) {
	srv := startMockADBServer(t)
	var ran []string
	srv.deviceFn = func(serial, service string, conn net.Conn) {
		ran = append(ran, service)
		_, _ = io.WriteString(conn, "OKAY")
		_, _ = io.WriteString(conn, "__PM_OK__\n")
	}
	client := NewClientWithAddr("127.0.0.1", srv.port())

	if err := client.MakeDir(context.Background(), "DEV1", "/sdcard/Download/new folder"); err != nil {
		t.Fatalf("MakeDir failed: %v", err)
	}
	if err := client.DeletePaths(context.Background(), "DEV1", []string{"/sdcard/Download/a.txt"}); err != nil {
		t.Fatalf("DeletePaths failed: %v", err)
	}
	// Protected paths must be refused without touching device.
	for _, bad := range []string{"/", "/sdcard", "/storage/emulated/0", "/system"} {
		if err := client.DeletePaths(context.Background(), "DEV1", []string{bad}); err == nil {
			t.Fatalf("expected protected path %q deletion to be rejected", bad)
		}
	}
	if len(ran) != 2 {
		t.Fatalf("expected exactly 2 shell commands executed, got %d: %v", len(ran), ran)
	}
}
