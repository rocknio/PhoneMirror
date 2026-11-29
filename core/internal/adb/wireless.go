package adb

import (
	"context"
	"fmt"
	"net"
	"net/http"
	"strconv"
	"strings"
	"time"
	"unicode"

	"github.com/phonemirror/core/internal/errs"
)

const defaultWirelessPort = 5555

// Prefer direct wlan0 interface address so active VPNs (tun0) or cellular data (rmnet) never hijack the LAN IP.
const wifiIPShellCmd = `ip -f inet addr show wlan0 2>/dev/null; echo "__PM_IP_FALLBACK__"; ip -f inet route get 1.1.1.1 2>/dev/null`

// WirelessEnableResult describes the result of switching a USB device to TCP/IP mode.
type WirelessEnableResult struct {
	IP             string `json:"ip"`
	Port           int    `json:"port"`
	WirelessSerial string `json:"wirelessSerial"`
}

func validateHostPort(raw string, allowDefaultPort bool) (string, error) {
	addr := strings.TrimSpace(raw)
	if addr == "" {
		return "", errs.New(errs.CodeInvalidRequest, http.StatusBadRequest, "wireless address (host:port) is required")
	}
	for _, r := range addr {
		if unicode.IsSpace(r) || unicode.IsControl(r) {
			return "", errs.New(errs.CodeInvalidRequest, http.StatusBadRequest, "wireless address contains invalid whitespace or control characters")
		}
	}
	if !strings.Contains(addr, ":") {
		if !allowDefaultPort {
			return "", errs.New(errs.CodeInvalidRequest, http.StatusBadRequest, "address must be in host:port format")
		}
		addr = net.JoinHostPort(addr, strconv.Itoa(defaultWirelessPort))
	}
	host, portStr, err := net.SplitHostPort(addr)
	if err != nil || strings.TrimSpace(host) == "" {
		return "", errs.New(errs.CodeInvalidRequest, http.StatusBadRequest, "address must be in valid host:port format")
	}
	port, err := strconv.Atoi(portStr)
	if err != nil || port < 1 || port > 65535 {
		return "", errs.New(errs.CodeInvalidRequest, http.StatusBadRequest, "port must be between 1 and 65535")
	}
	return net.JoinHostPort(host, strconv.Itoa(port)), nil
}

func validatePairCode(raw string) (string, error) {
	code := strings.TrimSpace(raw)
	if code == "" {
		return "", errs.New(errs.CodeInvalidRequest, http.StatusBadRequest, "pairing code is required")
	}
	if len(code) > 32 {
		return "", errs.New(errs.CodeInvalidRequest, http.StatusBadRequest, "pairing code is too long")
	}
	for _, r := range code {
		if r == ':' || unicode.IsSpace(r) || unicode.IsControl(r) || (!unicode.IsDigit(r) && !unicode.IsLetter(r)) {
			return "", errs.New(errs.CodeInvalidRequest, http.StatusBadRequest, "pairing code must contain only digits or letters")
		}
	}
	return code, nil
}

// extractPreferredWiFiIP prioritizes wlan0 interface addresses over default routes (which may point to tun0 VPN or rmnet cellular).
func extractPreferredWiFiIP(raw string) string {
	parts := strings.SplitN(raw, "__PM_IP_FALLBACK__", 2)
	if ip := extractIPv4(parts[0]); ip != "" {
		return ip
	}
	if len(parts) == 2 {
		return extractIPv4(parts[1])
	}
	return ""
}

// EnableWireless switches an active USB device to TCP/IP mode on port 5555 and connects to it.
func (c *Client) EnableWireless(ctx context.Context, serial string, port int) (WirelessEnableResult, error) {
	if port <= 0 || port > 65535 {
		port = defaultWirelessPort
	}
	ipOut, err := c.Shell(ctx, serial, wifiIPShellCmd)
	if err != nil {
		return WirelessEnableResult{}, errs.Wrap(errs.CodeWirelessConnectFailed, http.StatusBadRequest, "failed to read device Wi-Fi IP address", err)
	}
	ip := extractPreferredWiFiIP(ipOut)
	if ip == "" {
		return WirelessEnableResult{}, errs.New(errs.CodeWirelessConnectFailed, http.StatusPreconditionFailed, "device does not have an active Wi-Fi IPv4 address")
	}

	conn, err := c.OpenService(ctx, serial, fmt.Sprintf("tcpip:%d", port))
	if err != nil {
		return WirelessEnableResult{}, errs.Wrap(errs.CodeWirelessConnectFailed, http.StatusBadGateway, "failed to enable tcpip mode on device", err)
	}
	_ = conn.Close()

	target := net.JoinHostPort(ip, strconv.Itoa(port))
	// Give adbd on the phone a brief window to restart in TCP listening mode.
	var lastErr error
	for attempt := 0; attempt < 6; attempt++ {
		select {
		case <-ctx.Done():
			return WirelessEnableResult{}, ctx.Err()
		case <-time.After(400 * time.Millisecond):
		}
		if _, err := c.ConnectWireless(ctx, target); err == nil {
			return WirelessEnableResult{
				IP:             ip,
				Port:           port,
				WirelessSerial: target,
			}, nil
		} else {
			lastErr = err
		}
	}

	return WirelessEnableResult{}, errs.Wrap(
		errs.CodeWirelessConnectFailed,
		http.StatusBadGateway,
		fmt.Sprintf("enabled tcpip:%d on %s but failed to connect", port, target),
		lastErr,
	)
}

// ConnectWireless issues host:connect:<addr> to connect a wireless ADB endpoint.
// On macOS, if the reused ADB daemon fails with "No route to host" while TCP reachability from PhoneMirror itself succeeds
// (caused by macOS Local Network privacy blocking an older background adb server), returns an actionable diagnostic message.
func (c *Client) ConnectWireless(ctx context.Context, address string) (string, error) {
	addr, err := validateHostPort(address, true)
	if err != nil {
		return "", err
	}
	resp, err := c.HostQuery(ctx, "host:connect:"+addr)
	if err != nil {
		return "", errs.Wrap(errs.CodeWirelessConnectFailed, http.StatusBadGateway, "failed to connect wireless ADB device", err)
	}
	lower := strings.ToLower(strings.TrimSpace(resp))
	if strings.Contains(lower, "connected to") || strings.Contains(lower, "already connected") {
		return addr, nil
	}
	if strings.Contains(lower, "no route to host") {
		// Check whether the endpoint is actually reachable over LAN TCP directly from our process.
		probeConn, probeErr := net.DialTimeout("tcp", addr, 1500*time.Millisecond)
		if probeErr == nil {
			_ = probeConn.Close()
			return "", errs.New(
				errs.CodeWirelessConnectFailed,
				http.StatusBadGateway,
				fmt.Sprintf(
					"wireless connect blocked by existing ADB daemon (%s): target %s is reachable over LAN, likely blocked by macOS Local Network privacy on the reused adb daemon — run 'adb kill-server && adb start-server' or allow Local Network access",
					strings.TrimSpace(resp),
					addr,
				),
			)
		}
	}
	return "", errs.New(errs.CodeWirelessConnectFailed, http.StatusBadGateway, fmt.Sprintf("wireless connect rejected: %s", strings.TrimSpace(resp)))
}

func isMDNSWirelessSerial(raw string) bool {
	s := strings.TrimSpace(raw)
	if s == "" {
		return false
	}
	for _, r := range s {
		if unicode.IsControl(r) {
			return false
		}
	}
	return strings.Contains(s, "._adb-tls-connect._tcp") || strings.Contains(s, "._adb._tcp")
}

// DisconnectWireless issues host:disconnect:<target>, preserving Android 11+ mDNS wireless serials verbatim
// and checking ADB's text response for disconnect errors (R2C-002).
func (c *Client) DisconnectWireless(ctx context.Context, address string) error {
	trimmed := strings.TrimSpace(address)
	if trimmed == "" {
		return errs.New(errs.CodeInvalidRequest, http.StatusBadRequest, "wireless address or serial is required")
	}
	var target string
	if isMDNSWirelessSerial(trimmed) {
		target = trimmed
	} else {
		var err error
		target, err = validateHostPort(trimmed, true)
		if err != nil {
			return err
		}
	}
	resp, err := c.HostQuery(ctx, "host:disconnect:"+target)
	if err != nil {
		return errs.Wrap(errs.CodeWirelessConnectFailed, http.StatusBadGateway, "failed to disconnect wireless device", err)
	}
	lower := strings.ToLower(strings.TrimSpace(resp))
	if strings.Contains(lower, "error:") || strings.Contains(lower, "no such device") || strings.Contains(lower, "cannot disconnect") {
		return errs.New(errs.CodeWirelessConnectFailed, http.StatusBadGateway, fmt.Sprintf("wireless disconnect rejected: %s", strings.TrimSpace(resp)))
	}
	return nil
}

// PairWireless performs Android 11+ wireless debugging pairing via host:pair:<code>:<pairAddress>.
// If connectAddress is provided, it also connects immediately after successful pairing.
func (c *Client) PairWireless(ctx context.Context, pairAddress, code, connectAddress string) (string, error) {
	pairAddr, err := validateHostPort(pairAddress, false)
	if err != nil {
		return "", err
	}
	pairCode, err := validatePairCode(code)
	if err != nil {
		return "", err
	}

	var connAddr string
	if strings.TrimSpace(connectAddress) != "" {
		connAddr, err = validateHostPort(connectAddress, false)
		if err != nil {
			return "", err
		}
	}

	resp, err := c.HostQuery(ctx, fmt.Sprintf("host:pair:%s:%s", pairCode, pairAddr))
	if err != nil {
		return "", errs.Wrap(errs.CodeWirelessPairFailed, http.StatusBadGateway, "wireless pairing failed", err)
	}
	lower := strings.ToLower(strings.TrimSpace(resp))
	if !strings.Contains(lower, "successfully paired") {
		return "", errs.New(errs.CodeWirelessPairFailed, http.StatusBadRequest, fmt.Sprintf("wireless pairing failed: %s", strings.TrimSpace(resp)))
	}

	if connAddr != "" {
		return c.ConnectWireless(ctx, connAddr)
	}
	return pairAddr, nil
}
