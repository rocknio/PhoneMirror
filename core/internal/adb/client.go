package adb

import (
	"context"
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/phonemirror/core/internal/errs"
)

const (
	defaultAdbHost = "127.0.0.1"
	defaultAdbPort = 5037
	defaultTimeout = 5 * time.Second
)

// Client talks directly to an ADB server using the ADB smart-socket wire protocol.
type Client struct {
	mu          sync.RWMutex
	host        string
	port        int
	bundledPath string
	customPath  string
	source      string
	resolvedBin string
	version     int
	dialer      func(ctx context.Context, addr string) (net.Conn, error)
}

// DaemonStatus describes the current ADB daemon connection metadata.
type DaemonStatus struct {
	Connected bool   `json:"connected"`
	Source    string `json:"source"` // "existing", "custom", "system", "bundled", "none"
	Path      string `json:"path"`
	Port      int    `json:"port"`
	Version   int    `json:"version"`
}

// NewClient creates a new ADB smart-socket client targeting 127.0.0.1:${ANDROID_ADB_SERVER_PORT:-5037}.
func NewClient(bundledPath, customPath string) *Client {
	port := defaultAdbPort
	if raw := strings.TrimSpace(os.Getenv("ANDROID_ADB_SERVER_PORT")); raw != "" {
		if p, err := strconv.Atoi(raw); err == nil && p > 0 && p < 65536 {
			port = p
		}
	}
	return &Client{
		host:        defaultAdbHost,
		port:        port,
		bundledPath: bundledPath,
		customPath:  customPath,
		source:      "none",
	}
}

// NewClientWithAddr creates an ADB client bound to an explicit host:port (primarily for tests).
func NewClientWithAddr(host string, port int) *Client {
	return &Client{
		host:   host,
		port:   port,
		source: "existing",
	}
}

// Addr returns the ADB server TCP address.
func (c *Client) Addr() string {
	c.mu.RLock()
	defer c.mu.RUnlock()
	return net.JoinHostPort(c.host, strconv.Itoa(c.port))
}

// Port returns the configured ADB server port.
func (c *Client) Port() int {
	c.mu.RLock()
	defer c.mu.RUnlock()
	return c.port
}

// SetCustomPath updates the optional user-provided ADB binary path.
func (c *Client) SetCustomPath(customPath string) {
	c.mu.Lock()
	c.customPath = strings.TrimSpace(customPath)
	c.mu.Unlock()
}

// Status probes the ADB server and returns its current status without starting a new daemon.
func (c *Client) Status(ctx context.Context) DaemonStatus {
	v, err := c.HostVersion(ctx)
	c.mu.Lock()
	defer c.mu.Unlock()
	if err != nil {
		return DaemonStatus{
			Connected: false,
			Source:    c.source,
			Path:      c.resolvedBin,
			Port:      c.port,
			Version:   c.version,
		}
	}
	if c.source == "none" {
		c.source = "existing"
	}
	c.version = v
	return DaemonStatus{
		Connected: true,
		Source:    c.source,
		Path:      c.resolvedBin,
		Port:      c.port,
		Version:   v,
	}
}

func (c *Client) dial(ctx context.Context) (net.Conn, error) {
	addr := c.Addr()
	c.mu.RLock()
	customDialer := c.dialer
	c.mu.RUnlock()
	if customDialer != nil {
		return customDialer(ctx, addr)
	}
	d := net.Dialer{Timeout: defaultTimeout}
	conn, err := d.DialContext(ctx, "tcp", addr)
	if err == nil {
		if tc, ok := conn.(*net.TCPConn); ok {
			_ = tc.SetNoDelay(true)
		}
	}
	return conn, err
}

// SendCommand writes an ADB length-prefixed request (4 ASCII hex digits + payload).
func SendCommand(w io.Writer, cmd string) error {
	if len(cmd) > 0xffff {
		return fmt.Errorf("adb command too long: %d", len(cmd))
	}
	frame := fmt.Sprintf("%04x%s", len(cmd), cmd)
	_, err := io.WriteString(w, frame)
	return err
}

// ReadStatus reads the 4-byte ADB status ("OKAY" or "FAIL") and returns an error on FAIL.
func ReadStatus(r io.Reader) error {
	var status [4]byte
	if _, err := io.ReadFull(r, status[:]); err != nil {
		return err
	}
	switch string(status[:]) {
	case "OKAY":
		return nil
	case "FAIL":
		msg, err := ReadLengthPrefixed(r)
		if err != nil {
			return fmt.Errorf("adb FAIL (unreadable reason: %w)", err)
		}
		return &ProtocolError{Message: msg}
	default:
		return fmt.Errorf("unexpected adb status %q", string(status[:]))
	}
}

// ReadLengthPrefixed reads a 4-hex-digit length prefix followed by that many bytes.
func ReadLengthPrefixed(r io.Reader) (string, error) {
	var lenBuf [4]byte
	if _, err := io.ReadFull(r, lenBuf[:]); err != nil {
		return "", err
	}
	n, err := strconv.ParseInt(string(lenBuf[:]), 16, 32)
	if err != nil || n < 0 {
		return "", fmt.Errorf("invalid adb length header %q", string(lenBuf[:]))
	}
	if n == 0 {
		return "", nil
	}
	buf := make([]byte, n)
	if _, err := io.ReadFull(r, buf); err != nil {
		return "", err
	}
	return string(buf), nil
}

// ProtocolError wraps an ADB "FAIL" message from the daemon.
type ProtocolError struct {
	Message string
}

func (e *ProtocolError) Error() string {
	return "adb error: " + e.Message
}

// HostVersion queries "host:version" and returns the integer server protocol version.
func (c *Client) HostVersion(ctx context.Context) (int, error) {
	resp, err := c.HostQuery(ctx, "host:version")
	if err != nil {
		return 0, err
	}
	v, err := strconv.ParseInt(strings.TrimSpace(resp), 16, 32)
	if err != nil {
		return 0, fmt.Errorf("invalid host:version %q: %w", resp, err)
	}
	return int(v), nil
}

// HostQuery sends a host-scoped command and reads a length-prefixed response string.
// If the daemon replies with OKAY followed immediately by EOF (empty response), returns "", nil.
func (c *Client) HostQuery(ctx context.Context, cmd string) (string, error) {
	conn, err := c.dial(ctx)
	if err != nil {
		return "", err
	}
	defer conn.Close()
	if dl, ok := ctx.Deadline(); ok {
		_ = conn.SetDeadline(dl)
	}
	if err := SendCommand(conn, cmd); err != nil {
		return "", err
	}
	if err := ReadStatus(conn); err != nil {
		return "", err
	}
	resp, err := ReadLengthPrefixed(conn)
	if errors.Is(err, io.EOF) {
		return "", nil
	}
	return resp, err
}

// HostCommand is an alias for HostQuery, using the standard ADB length-prefixed reply format without lossy peeking.
func (c *Client) HostCommand(ctx context.Context, cmd string) (string, error) {
	return c.HostQuery(ctx, cmd)
}

// OpenTransport opens a new TCP connection to ADB bound to a specific device serial.
func (c *Client) OpenTransport(ctx context.Context, serial string) (net.Conn, error) {
	if strings.TrimSpace(serial) == "" {
		return nil, errs.New(errs.CodeInvalidRequest, http.StatusBadRequest, "device serial is required")
	}
	conn, err := c.dial(ctx)
	if err != nil {
		return nil, errs.Wrap(errs.CodeAdbDaemonFailed, http.StatusServiceUnavailable, "failed to connect to ADB daemon", err)
	}
	if dl, ok := ctx.Deadline(); ok {
		_ = conn.SetDeadline(dl)
	}
	if err := SendCommand(conn, "host:transport:"+serial); err != nil {
		_ = conn.Close()
		return nil, err
	}
	if err := ReadStatus(conn); err != nil {
		_ = conn.Close()
		return nil, classifyTransportError(err, serial)
	}
	// Clear deadline for streaming connections after transport binding succeeds.
	_ = conn.SetDeadline(time.Time{})
	return conn, nil
}

func classifyTransportError(err error, serial string) error {
	var pe *ProtocolError
	if errors.As(err, &pe) {
		msg := strings.ToLower(pe.Message)
		switch {
		case strings.Contains(msg, "unauthorized"):
			return errs.Wrap(errs.CodeDeviceUnauthorized, http.StatusPreconditionFailed, "device is unauthorized; approve USB debugging on the phone", err).WithDetails(map[string]any{"serial": serial})
		case strings.Contains(msg, "offline"):
			return errs.Wrap(errs.CodeDeviceOffline, http.StatusConflict, "device is offline", err).WithDetails(map[string]any{"serial": serial})
		case strings.Contains(msg, "not found"):
			return errs.Wrap(errs.CodeNotFound, http.StatusNotFound, "device not found", err).WithDetails(map[string]any{"serial": serial})
		}
	}
	return err
}

// OpenService opens a device-scoped ADB service (e.g. "shell:...", "exec:...", "localabstract:...", "sync:").
func (c *Client) OpenService(ctx context.Context, serial, service string) (net.Conn, error) {
	conn, err := c.OpenTransport(ctx, serial)
	if err != nil {
		return nil, err
	}
	if dl, ok := ctx.Deadline(); ok {
		_ = conn.SetDeadline(dl)
	}
	if err := SendCommand(conn, service); err != nil {
		_ = conn.Close()
		return nil, err
	}
	if err := ReadStatus(conn); err != nil {
		_ = conn.Close()
		return nil, err
	}
	_ = conn.SetDeadline(time.Time{})
	return conn, nil
}

// Shell executes a shell command on the device and returns combined output.
func (c *Client) Shell(ctx context.Context, serial, command string) (string, error) {
	conn, err := c.OpenService(ctx, serial, "shell:"+command)
	if err != nil {
		return "", err
	}
	defer conn.Close()

	done := make(chan struct{})
	go func() {
		select {
		case <-ctx.Done():
			_ = conn.Close()
		case <-done:
		}
	}()
	defer close(done)

	out, err := io.ReadAll(conn)
	if err != nil && ctx.Err() != nil {
		return "", ctx.Err()
	}
	return string(out), err
}

// ExecBinary executes an "exec:" service returning raw unmangled binary stdout (e.g. "screencap -p").
func (c *Client) ExecBinary(ctx context.Context, serial, command string) ([]byte, error) {
	conn, err := c.OpenService(ctx, serial, "exec:"+command)
	if err != nil {
		return nil, err
	}
	defer conn.Close()

	done := make(chan struct{})
	go func() {
		select {
		case <-ctx.Done():
			_ = conn.Close()
		case <-done:
		}
	}()
	defer close(done)

	out, err := io.ReadAll(conn)
	if err != nil && ctx.Err() != nil {
		return nil, ctx.Err()
	}
	return out, err
}

// writeSyncHeader writes a 4-byte sync command ID and 4-byte little-endian uint32 argument.
func writeSyncHeader(w io.Writer, id string, arg uint32) error {
	var buf [8]byte
	copy(buf[0:4], id)
	binary.LittleEndian.PutUint32(buf[4:8], arg)
	_, err := w.Write(buf[:])
	return err
}

// readSyncHeader reads an 8-byte sync response header (4B ID + 4B little-endian uint32).
func readSyncHeader(r io.Reader) (string, uint32, error) {
	var buf [8]byte
	if _, err := io.ReadFull(r, buf[:]); err != nil {
		return "", 0, err
	}
	return string(buf[0:4]), binary.LittleEndian.Uint32(buf[4:8]), nil
}
