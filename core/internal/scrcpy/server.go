package scrcpy

import (
	"bufio"
	"context"
	"crypto/rand"
	"encoding/binary"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"strings"
	"time"

	"github.com/phonemirror/core/internal/adb"
	"github.com/phonemirror/core/internal/errs"
)

// RemoteServerJarPathForSCID returns an isolated remote path for each scrcpy-server invocation
// so scrcpy's CleanUp.unlinkSelf() never races with concurrent launches or fast reconnects.
func RemoteServerJarPathForSCID(scid string) string {
	return fmt.Sprintf("/data/local/tmp/phonemirror-scrcpy-%s.jar", scid)
}

// LaunchOptions configures one scrcpy-server execution on an Android device.
type LaunchOptions struct {
	Serial         string
	JarPath        string
	ServerVersion  string
	VideoCodec     string // "h264" or "h265"
	VideoEncoder   string // optional explicit Android MediaCodec encoder name
	MaxSize        int
	MaxFps         int
	VideoBitRate   int
	AudioEnabled   bool
	AudioDup       bool // Android 13+: audio_source=playback + audio_dup=true (play on both phone & PC)
	StayAwake      bool
	DisplayID      int
	NewDisplaySpec string // e.g. "1080x1920/320" or "" (virtual display)
	StartApp       string // e.g. "+com.tencent.mm" (launch app on mirror / virtual display)
}

// RunningServer encapsulates the live sockets for one scrcpy-server invocation.
type RunningServer struct {
	SCID        string
	DeviceName  string
	ShellConn   net.Conn
	VideoConn   net.Conn
	AudioConn   net.Conn
	ControlConn net.Conn
}

// Close tears down all sockets associated with this scrcpy-server run.
func (r *RunningServer) Close() {
	if r == nil {
		return
	}
	if r.ControlConn != nil {
		_ = r.ControlConn.Close()
	}
	if r.VideoConn != nil {
		_ = r.VideoConn.Close()
	}
	if r.AudioConn != nil {
		_ = r.AudioConn.Close()
	}
	if r.ShellConn != nil {
		_ = r.ShellConn.Close()
	}
}

// PushServerJar pushes scrcpy-server.jar to the unique scid-scoped remote path.
func PushServerJar(ctx context.Context, client *adb.Client, serial, localJarPath, remoteJarPath string) error {
	if strings.TrimSpace(localJarPath) == "" {
		return errs.New(errs.CodeScrcpyPushFailed, http.StatusFailedDependency, "scrcpy-server.jar path is not configured")
	}
	if info, err := os.Stat(localJarPath); err != nil || info.IsDir() {
		return errs.Wrap(errs.CodeScrcpyPushFailed, http.StatusFailedDependency, "failed to access local scrcpy-server.jar", err)
	}
	if err := client.PushFile(ctx, serial, localJarPath, remoteJarPath, 0o644, nil); err != nil {
		return errs.Wrap(errs.CodeScrcpyPushFailed, http.StatusBadGateway, "failed to push scrcpy-server.jar to device", err)
	}
	return nil
}

// BuildServerCommand formats the app_process command line for scrcpy-server v3.x.
// Note: clipboard_autosync=true is required so scrcpy-server registers Android's IOnPrimaryClipChangedListener
// and delivers Device->Host clipboard updates; PhoneMirror's ClipboardCoordinator filters IME echoes & loops.
func BuildServerCommand(opts LaunchOptions, scid string) string {
	codec := opts.VideoCodec
	if codec != "h265" {
		codec = "h264"
	}
	ver := opts.ServerVersion
	if ver == "" {
		ver = "3.3.4"
	}
	remoteJar := RemoteServerJarPathForSCID(scid)
	args := []string{
		fmt.Sprintf("CLASSPATH=%s", remoteJar),
		"app_process", "/", "com.genymobile.scrcpy.Server", ver,
		fmt.Sprintf("scid=%s", scid),
		"log_level=info",
		"tunnel_forward=true",
		"video=true",
		fmt.Sprintf("video_codec=%s", codec),
		"video_codec_options=i-frame-interval=2,latency=0",
		fmt.Sprintf("max_size=%d", opts.MaxSize),
		fmt.Sprintf("max_fps=%d", opts.MaxFps),
		fmt.Sprintf("video_bit_rate=%d", opts.VideoBitRate),
		fmt.Sprintf("audio=%t", opts.AudioEnabled),
		"audio_codec=opus",
		"control=true",
		"clipboard_autosync=true",
		"power_off_on_close=false",
		fmt.Sprintf("stay_awake=%t", opts.StayAwake),
		"cleanup=true",
		"send_device_meta=true",
		"send_codec_meta=true",
		"send_frame_meta=true",
		"raw_stream=false",
	}
	if strings.TrimSpace(opts.VideoEncoder) != "" {
		args = append(args, fmt.Sprintf("video_encoder=%s", strings.TrimSpace(opts.VideoEncoder)))
	}
	if opts.AudioEnabled && opts.AudioDup {
		// Android 13+ (API 33+): duplicate audio playback so both phone and PC play simultaneously.
		args = append(args, "audio_source=playback", "audio_dup=true")
	}
	if opts.DisplayID > 0 {
		args = append(args, fmt.Sprintf("display_id=%d", opts.DisplayID))
	}
	if strings.TrimSpace(opts.NewDisplaySpec) != "" {
		args = append(args, fmt.Sprintf("new_display=%s", strings.TrimSpace(opts.NewDisplaySpec)))
	}
	// NOTE: scrcpy v3.x has no start_app server command-line option (unknown options are
	// silently ignored, leaving the virtual display blank). Apps on app windows are started
	// via the TYPE_START_APP control message sent by Session once streaming begins.
	return strings.Join(args, " ")
}

// LaunchServer pushes scrcpy-server.jar to an isolated path, launches app_process, monitors stderr for ROM permission issues,
// and establishes Video, optional Audio, and Control sockets via ADB localabstract tunneling.
func LaunchServer(ctx context.Context, client *adb.Client, opts LaunchOptions, onServerLog func(line string)) (*RunningServer, error) {
	scid := generateSCID()
	remoteJar := RemoteServerJarPathForSCID(scid)
	if err := PushServerJar(ctx, client, opts.Serial, opts.JarPath, remoteJar); err != nil {
		return nil, err
	}

	cleanupJarOnFailure := func() {
		cleanCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 3*time.Second)
		defer cancel()
		_, _ = client.Shell(cleanCtx, opts.Serial, "rm -f "+adb.POSIXQuote(remoteJar))
	}

	cmd := BuildServerCommand(opts, scid)
	shellConn, err := client.OpenService(ctx, opts.Serial, "shell:"+cmd)
	if err != nil {
		cleanupJarOnFailure()
		return nil, errs.Wrap(errs.CodeSessionStartTimeout, http.StatusBadGateway, "failed to start scrcpy-server shell process", err)
	}

	// Drain shell stdout/stderr continuously so app_process never blocks and ROM permission errors are caught immediately.
	go func() {
		scanner := bufio.NewScanner(shellConn)
		scanner.Buffer(make([]byte, 4096), 64*1024)
		for scanner.Scan() {
			line := scanner.Text()
			if onServerLog != nil {
				onServerLog(line)
			}
		}
	}()

	abstractService := "localabstract:scrcpy_" + scid
	videoConn, err := dialAbstractWithRetry(ctx, client, opts.Serial, abstractService, 5*time.Second)
	if err != nil {
		_ = shellConn.Close()
		cleanupJarOnFailure()
		return nil, errs.Wrap(errs.CodeSessionStartTimeout, http.StatusGatewayTimeout, "timed out connecting scrcpy video socket", err)
	}

	// Read mandatory 1-byte dummy byte sent on the first forward socket connection.
	_ = videoConn.SetReadDeadline(time.Now().Add(4 * time.Second))
	var dummy [1]byte
	if _, err := io.ReadFull(videoConn, dummy[:]); err != nil {
		_ = videoConn.Close()
		_ = shellConn.Close()
		cleanupJarOnFailure()
		return nil, errs.Wrap(errs.CodeSessionStartTimeout, http.StatusGatewayTimeout, "failed reading scrcpy handshake dummy byte", err)
	}

	var audioConn net.Conn
	if opts.AudioEnabled {
		audioConn, err = dialAbstractWithRetry(ctx, client, opts.Serial, abstractService, 3*time.Second)
		if err != nil {
			_ = videoConn.Close()
			_ = shellConn.Close()
			cleanupJarOnFailure()
			return nil, errs.Wrap(errs.CodeSessionStartTimeout, http.StatusGatewayTimeout, "failed connecting scrcpy audio socket", err)
		}
	}

	controlConn, err := dialAbstractWithRetry(ctx, client, opts.Serial, abstractService, 3*time.Second)
	if err != nil {
		if audioConn != nil {
			_ = audioConn.Close()
		}
		_ = videoConn.Close()
		_ = shellConn.Close()
		cleanupJarOnFailure()
		return nil, errs.Wrap(errs.CodeSessionStartTimeout, http.StatusGatewayTimeout, "failed connecting scrcpy control socket", err)
	}

	// Read 64-byte NUL-padded device name metadata on video socket.
	var nameBuf [64]byte
	if _, err := io.ReadFull(videoConn, nameBuf[:]); err != nil {
		_ = controlConn.Close()
		if audioConn != nil {
			_ = audioConn.Close()
		}
		_ = videoConn.Close()
		_ = shellConn.Close()
		cleanupJarOnFailure()
		return nil, errs.Wrap(errs.CodeSessionStartTimeout, http.StatusGatewayTimeout, "failed reading scrcpy device metadata", err)
	}
	_ = videoConn.SetReadDeadline(time.Time{})

	deviceName := strings.TrimRight(string(nameBuf[:]), "\x00 ")
	return &RunningServer{
		SCID:        scid,
		DeviceName:  deviceName,
		ShellConn:   shellConn,
		VideoConn:   videoConn,
		AudioConn:   audioConn,
		ControlConn: controlConn,
	}, nil
}

func dialAbstractWithRetry(ctx context.Context, client *adb.Client, serial, service string, timeout time.Duration) (net.Conn, error) {
	deadline := time.Now().Add(timeout)
	var lastErr error
	for time.Now().Before(deadline) {
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		dialCtx, cancel := context.WithTimeout(ctx, 1200*time.Millisecond)
		conn, err := client.OpenService(dialCtx, serial, service)
		cancel()
		if err == nil {
			return conn, nil
		}
		lastErr = err
		select {
		case <-ctx.Done():
			return nil, ctx.Err()
		case <-time.After(80 * time.Millisecond):
		}
	}
	if lastErr == nil {
		lastErr = context.DeadlineExceeded
	}
	return nil, lastErr
}

// DetectInputPermissionDenied checks whether a scrcpy-server stderr line indicates ROM input injection restriction.
func DetectInputPermissionDenied(logLine string) bool {
	lower := strings.ToLower(logLine)
	return strings.Contains(lower, "inject_events") &&
		(strings.Contains(lower, "securityexception") || strings.Contains(lower, "permission"))
}

// generateSCID creates a 31-bit random lowercase 8-hex-character scrcpy session ID.
func generateSCID() string {
	var b [4]byte
	_, _ = rand.Read(b[:])
	v := binary.BigEndian.Uint32(b[:]) & 0x7FFFFFFF
	return fmt.Sprintf("%08x", v)
}
