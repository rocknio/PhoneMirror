package adb

import (
	"context"
	"net"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/phonemirror/core/internal/errs"
)

// Device describes an ADB-attached Android device with enriched metadata.
type Device struct {
	Serial          string   `json:"serial"`
	DeviceKey       string   `json:"deviceKey"`
	State           string   `json:"state"`          // "device", "unauthorized", "offline", etc.
	ConnectionType  string   `json:"connectionType"` // "usb" or "wifi"
	Manufacturer    string   `json:"manufacturer,omitempty"`
	Brand           string   `json:"brand,omitempty"`
	MarketName      string   `json:"marketName,omitempty"`
	Vendor          string   `json:"vendor,omitempty"` // normalized: xiaomi/oppo/vivo/huawei/generic
	Model           string   `json:"model,omitempty"`
	Product         string   `json:"product,omitempty"`
	AndroidVersion  string   `json:"androidVersion,omitempty"`
	SDKInt          int      `json:"sdkInt,omitempty"`
	Supported       bool     `json:"supported"`      // SDK >= 29 (Android 10+)
	AudioSupported  bool     `json:"audioSupported"` // SDK >= 30 (Android 11+)
	Width           int      `json:"width,omitempty"`
	Height          int      `json:"height,omitempty"`
	DensityDpi      int      `json:"densityDpi,omitempty"` // effective density (override > physical), 0 if unknown
	IPAddress       string   `json:"ipAddress,omitempty"`
	TransportID     string   `json:"transportId,omitempty"`
	ConnectionTypes []string `json:"connectionTypes,omitempty"` // e.g. ["usb","wifi"] when same physical device has multiple transports
	WirelessSerials []string `json:"wirelessSerials,omitempty"` // all active Wi-Fi ADB serials for this physical device
}

// Tracker maintains a live snapshot of connected ADB devices via host:track-devices-l.
type Tracker struct {
	client    *Client
	mu        sync.RWMutex
	devices   map[string]Device
	metaCache map[string]deviceMeta
	probing   map[string]struct{}
	listeners map[int]func([]Device)
	nextID    int
}

type deviceMeta struct {
	deviceKey      string
	manufacturer   string
	brand          string
	marketName     string
	vendor         string
	model          string
	androidVersion string
	sdkInt         int
	width          int
	height         int
	densityDpi     int
	ipAddress      string
}

// NewTracker creates a device tracker backed by the provided ADB client.
func NewTracker(client *Client) *Tracker {
	return &Tracker{
		client:    client,
		devices:   make(map[string]Device),
		metaCache: make(map[string]deviceMeta),
		probing:   make(map[string]struct{}),
		listeners: make(map[int]func([]Device)),
	}
}

// Subscribe registers a callback invoked whenever the device list changes.
func (t *Tracker) Subscribe(fn func([]Device)) func() {
	t.mu.Lock()
	id := t.nextID
	t.nextID++
	t.listeners[id] = fn
	t.mu.Unlock()
	return func() {
		t.mu.Lock()
		delete(t.listeners, id)
		t.mu.Unlock()
	}
}

// Devices returns a deterministic snapshot of all currently tracked devices,
// deduplicated by physical deviceKey (preferring online USB > online Wi-Fi IP:port > online Wi-Fi mDNS > unauthorized/offline).
func (t *Tracker) Devices() []Device {
	t.mu.RLock()
	raw := make([]Device, 0, len(t.devices))
	for _, d := range t.devices {
		raw = append(raw, d)
	}
	t.mu.RUnlock()
	return DeduplicateDevices(raw)
}

// RawDevices returns all underlying ADB transports before physical device merging.
func (t *Tracker) RawDevices() []Device {
	t.mu.RLock()
	out := make([]Device, 0, len(t.devices))
	for _, d := range t.devices {
		out = append(out, d)
	}
	t.mu.RUnlock()
	sort.Slice(out, func(i, j int) bool {
		return out[i].Serial < out[j].Serial
	})
	return out
}

func transportPriority(d Device) int {
	score := 0
	switch d.State {
	case "device":
		score += 100
	case "unauthorized":
		score += 50
	default:
		score += 10
	}
	if d.ConnectionType == "usb" {
		score += 30
	} else if !strings.Contains(d.Serial, "._adb") {
		// Explicit ip:port Wi-Fi transport preferred over mDNS service alias
		score += 20
	} else {
		score += 10
	}
	return score
}

// DeduplicateDevices merges multiple ADB transports belonging to the same physical phone (same deviceKey)
// into one primary Device entry while preserving all connectionTypes and wirelessSerials.
func DeduplicateDevices(raw []Device) []Device {
	if len(raw) == 0 {
		return nil
	}
	groups := make(map[string][]Device, len(raw))
	for _, d := range raw {
		key := d.DeviceKey
		if key == "" {
			key = d.Serial
		}
		groups[key] = append(groups[key], d)
	}

	out := make([]Device, 0, len(groups))
	for _, list := range groups {
		sort.Slice(list, func(i, j int) bool {
			pi, pj := transportPriority(list[i]), transportPriority(list[j])
			if pi != pj {
				return pi > pj
			}
			return list[i].Serial < list[j].Serial
		})

		primary := list[0]
		hasUSB := false
		hasWifi := false
		wifiSerialSet := make(map[string]struct{})
		for _, item := range list {
			if item.ConnectionType == "usb" {
				hasUSB = true
			} else if item.ConnectionType == "wifi" {
				hasWifi = true
				wifiSerialSet[item.Serial] = struct{}{}
			}
			// Backfill any metadata present on secondary transports if primary lacks it.
			if primary.IPAddress == "" && item.IPAddress != "" {
				primary.IPAddress = item.IPAddress
			}
			if primary.MarketName == "" && item.MarketName != "" {
				primary.MarketName = item.MarketName
			}
			if primary.Brand == "" && item.Brand != "" {
				primary.Brand = item.Brand
			}
			if primary.Manufacturer == "" && item.Manufacturer != "" {
				primary.Manufacturer = item.Manufacturer
			}
		}

		var connTypes []string
		if hasUSB {
			connTypes = append(connTypes, "usb")
		}
		if hasWifi {
			connTypes = append(connTypes, "wifi")
		}
		primary.ConnectionTypes = connTypes

		if len(wifiSerialSet) > 0 {
			ws := make([]string, 0, len(wifiSerialSet))
			for s := range wifiSerialSet {
				ws = append(ws, s)
			}
			sort.Strings(ws)
			primary.WirelessSerials = ws
		}
		out = append(out, primary)
	}

	sort.Slice(out, func(i, j int) bool {
		if out[i].DeviceKey != out[j].DeviceKey {
			return out[i].DeviceKey < out[j].DeviceKey
		}
		return out[i].Serial < out[j].Serial
	})
	return out
}

// Get returns a single device by serial.
func (t *Tracker) Get(serial string) (Device, bool) {
	t.mu.RLock()
	d, ok := t.devices[serial]
	t.mu.RUnlock()
	return d, ok
}

// Run blocks until ctx is canceled, continuously tracking ADB device state changes.
func (t *Tracker) Run(ctx context.Context) {
	backoff := 300 * time.Millisecond
	for {
		if ctx.Err() != nil {
			return
		}
		err := t.trackOnce(ctx)
		if ctx.Err() != nil {
			return
		}
		if err != nil {
			// Ensure daemon if unreachable before retrying.
			_, _ = t.client.EnsureDaemon(ctx)
		}
		select {
		case <-ctx.Done():
			return
		case <-time.After(backoff):
			if backoff < 3*time.Second {
				backoff *= 2
				if backoff > 3*time.Second {
					backoff = 3 * time.Second
				}
			}
		}
	}
}

func (t *Tracker) trackOnce(ctx context.Context) error {
	conn, err := t.client.dial(ctx)
	if err != nil {
		return err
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

	if err := SendCommand(conn, "host:track-devices-l"); err != nil {
		return err
	}
	if err := ReadStatus(conn); err != nil {
		return err
	}

	for {
		payload, err := ReadLengthPrefixed(conn)
		if err != nil {
			return err
		}
		parsed := ParseTrackDevicesOutput(payload)
		t.applySnapshot(ctx, parsed, false)
	}
}

// RefreshNow performs a one-shot host:devices-l query and updates the snapshot (waiting for newly probed metadata).
func (t *Tracker) RefreshNow(ctx context.Context) ([]Device, error) {
	payload, err := t.client.HostQuery(ctx, "host:devices-l")
	if err != nil {
		return nil, err
	}
	parsed := ParseTrackDevicesOutput(payload)
	t.applySnapshot(ctx, parsed, true)
	return t.Devices(), nil
}

func (t *Tracker) applySnapshot(ctx context.Context, rawList []Device, waitProbes bool) {
	var toProbe []string

	t.mu.Lock()
	next := make(map[string]Device, len(rawList))
	present := make(map[string]struct{}, len(rawList))
	for _, dev := range rawList {
		present[dev.Serial] = struct{}{}
		if meta, ok := t.metaCache[dev.Serial]; ok {
			applyMeta(&dev, meta)
		} else if dev.State == "device" {
			if _, already := t.probing[dev.Serial]; !already {
				t.probing[dev.Serial] = struct{}{}
				toProbe = append(toProbe, dev.Serial)
			}
		}
		next[dev.Serial] = dev
	}
	// Evict metadata cache for disconnected devices so re-plugged devices re-probe cleanly.
	for serial := range t.metaCache {
		if _, ok := present[serial]; !ok {
			delete(t.metaCache, serial)
		}
	}
	t.devices = next
	t.mu.Unlock()

	t.notify()

	if len(toProbe) == 0 {
		return
	}

	var wg sync.WaitGroup
	for _, serial := range toProbe {
		wg.Add(1)
		go func(s string) {
			defer wg.Done()
			defer func() {
				t.mu.Lock()
				delete(t.probing, s)
				t.mu.Unlock()
			}()

			probeCtx, cancel := context.WithTimeout(ctx, 4*time.Second)
			defer cancel()
			meta, err := t.probeDeviceMeta(probeCtx, s)
			if err != nil {
				return
			}
			updated := false
			t.mu.Lock()
			if d, ok := t.devices[s]; ok && d.State == "device" {
				t.metaCache[s] = meta
				applyMeta(&d, meta)
				t.devices[s] = d
				updated = true
			}
			t.mu.Unlock()
			if updated && !waitProbes {
				t.notify()
			}
		}(serial)
	}
	if waitProbes {
		wg.Wait()
		t.notify()
	}
}

func (t *Tracker) notify() {
	snapshot := t.Devices()
	t.mu.RLock()
	cbs := make([]func([]Device), 0, len(t.listeners))
	for _, fn := range t.listeners {
		cbs = append(cbs, fn)
	}
	t.mu.RUnlock()

	for _, fn := range cbs {
		fn(snapshot)
	}
}

func applyMeta(d *Device, m deviceMeta) {
	if m.deviceKey != "" {
		d.DeviceKey = m.deviceKey
	}
	if m.manufacturer != "" {
		d.Manufacturer = m.manufacturer
	}
	if m.brand != "" {
		d.Brand = m.brand
	}
	if m.marketName != "" {
		d.MarketName = m.marketName
	}
	d.Vendor = m.vendor
	if m.model != "" {
		d.Model = m.model
	}
	if m.androidVersion != "" {
		d.AndroidVersion = m.androidVersion
	}
	if m.sdkInt > 0 {
		d.SDKInt = m.sdkInt
		d.Supported = m.sdkInt >= 29
		d.AudioSupported = m.sdkInt >= 30
	}
	if m.width > 0 && m.height > 0 {
		d.Width = m.width
		d.Height = m.height
	}
	if m.densityDpi > 0 {
		d.DensityDpi = m.densityDpi
	}
	if m.ipAddress != "" {
		d.IPAddress = m.ipAddress
	}
}

const probeMetaShellCmd = `getprop ro.product.manufacturer; echo "__PM_SEP__"; ` +
	`getprop ro.product.brand; echo "__PM_SEP__"; ` +
	`getprop ro.product.model; echo "__PM_SEP__"; ` +
	`getprop ro.build.version.release; echo "__PM_SEP__"; ` +
	`getprop ro.build.version.sdk; echo "__PM_SEP__"; ` +
	`getprop ro.serialno; echo "__PM_SEP__"; ` +
	`wm size; echo "__PM_SEP__"; ` +
	`wm density; echo "__PM_SEP__"; ` +
	wifiIPShellCmd + `; echo "__PM_SEP__"; ` +
	`getprop ro.product.marketname; echo "__PM_SEP__"; ` +
	`getprop ro.product.vendor.marketname; echo "__PM_SEP__"; ` +
	`getprop ro.product.odm.marketname; echo "__PM_SEP__"; ` +
	`getprop ro.config.marketing_name; echo "__PM_SEP__"; ` +
	`getprop ro.vendor.oplus.market.name`

func (t *Tracker) probeDeviceMeta(ctx context.Context, serial string) (deviceMeta, error) {
	out, err := t.client.Shell(ctx, serial, probeMetaShellCmd)
	if err != nil {
		return deviceMeta{}, err
	}
	return parseProbeOutput(serial, out), nil
}

var (
	wmSizeRe    = regexp.MustCompile(`(\d+)x(\d+)`)
	wmDensityRe = regexp.MustCompile(`density\D*(\d+)`)
	routeSrcRe  = regexp.MustCompile(`\bsrc\s+(\d+\.\d+\.\d+\.\d+)`)
	inetAddrRe  = regexp.MustCompile(`\binet\s+(\d+\.\d+\.\d+\.\d+)/`)
)

// pickWmLine returns the `wm size` / `wm density` output line holding the effective value: a user
// "Override" wins over "Physical", mirroring how Android applies display-size/density overrides.
func pickWmLine(out string) string {
	physical := ""
	for _, line := range strings.Split(out, "\n") {
		lower := strings.ToLower(line)
		if strings.Contains(lower, "override") {
			return line
		}
		if physical == "" && strings.Contains(lower, "physical") {
			physical = line
		}
	}
	return physical
}

func parseProbeOutput(serial, raw string) deviceMeta {
	parts := strings.Split(raw, "__PM_SEP__")
	get := func(idx int) string {
		if idx >= len(parts) {
			return ""
		}
		return strings.TrimSpace(parts[idx])
	}

	manufacturer := get(0)
	brand := get(1)
	model := get(2)
	release := get(3)
	sdkInt, _ := strconv.Atoi(get(4))
	roSerial := get(5)
	wmOut := get(6)
	densityOut := get(7)
	ipOut := get(8)
	marketName := ""
	for _, idx := range []int{9, 10, 11, 12, 13} {
		if v := get(idx); v != "" {
			marketName = v
			break
		}
	}

	deviceKey := serial
	if roSerial != "" && !strings.EqualFold(roSerial, "unknown") {
		deviceKey = roSerial
	}

	var w, h int
	if m := wmSizeRe.FindStringSubmatch(pickWmLine(wmOut)); len(m) == 3 {
		w, _ = strconv.Atoi(m[1])
		h, _ = strconv.Atoi(m[2])
	}

	// 0 (unknown) when `wm density` is unsupported or failed; callers must tolerate that.
	var densityDpi int
	if m := wmDensityRe.FindStringSubmatch(pickWmLine(densityOut)); len(m) == 2 {
		densityDpi, _ = strconv.Atoi(m[1])
	}

	ipAddr := extractPreferredWiFiIP(ipOut)
	if ipAddr == "" {
		if host, _, err := net.SplitHostPort(serial); err == nil && net.ParseIP(host) != nil {
			ipAddr = host
		}
	}

	return deviceMeta{
		deviceKey:      deviceKey,
		manufacturer:   manufacturer,
		brand:          brand,
		marketName:     marketName,
		vendor:         errs.NormalizeVendor(manufacturer, brand),
		model:          model,
		androidVersion: release,
		sdkInt:         sdkInt,
		width:          w,
		height:         h,
		densityDpi:     densityDpi,
		ipAddress:      ipAddr,
	}
}

func extractIPv4(raw string) string {
	if m := routeSrcRe.FindStringSubmatch(raw); len(m) == 2 {
		return m[1]
	}
	if m := inetAddrRe.FindStringSubmatch(raw); len(m) == 2 {
		return m[1]
	}
	return ""
}

// knownADBDeviceStates lists valid second-column state tokens in `adb devices -l` / `host:track-devices-l`.
// mDNS wireless serials on macOS/Android can contain spaces (e.g. `adb-SERIAL-xyz (2)._adb-tls-connect._tcp`),
// so we locate the state token rather than blindly splitting on the first whitespace.
var knownADBDeviceStates = map[string]bool{
	"device":       true,
	"offline":      true,
	"unauthorized": true,
	"authorizing":  true,
	"connecting":   true,
	"recovery":     true,
	"sideload":     true,
	"bootloader":   true,
	"rescue":       true,
	"host":         true,
	"no":           true, // "no permissions"
}

// ParseTrackDevicesOutput parses lines returned by "host:track-devices-l" or "host:devices-l".
func ParseTrackDevicesOutput(payload string) []Device {
	var devices []Device
	for _, rawLine := range strings.Split(payload, "\n") {
		line := strings.TrimSpace(rawLine)
		if line == "" {
			continue
		}
		fields := strings.Fields(line)
		if len(fields) < 2 {
			continue
		}

		// Find the first valid ADB state token after index 0 so serials containing spaces
		// (like `adb-9PH67...-rITtU5 (2)._adb-tls-connect._tcp`) stay intact.
		stateIdx := 1
		if !knownADBDeviceStates[fields[1]] {
			for i := 2; i < len(fields); i++ {
				if knownADBDeviceStates[fields[i]] {
					stateIdx = i
					break
				}
			}
		}

		serial := strings.Join(fields[:stateIdx], " ")
		state := fields[stateIdx]
		metaStart := stateIdx + 1
		if state == "no" && metaStart < len(fields) && fields[metaStart] == "permissions" {
			state = "no permissions"
			metaStart++
		}

		dev := Device{
			Serial:         serial,
			DeviceKey:      serial,
			State:          state,
			ConnectionType: inferConnectionType(serial),
			Vendor:         "generic",
			Supported:      true, // Refined once metadata is probed.
			AudioSupported: true, // Refined to sdkInt >= 30 once metadata is probed (avoids false audio disable during early auto-open).
		}
		for _, kv := range fields[metaStart:] {
			parts := strings.SplitN(kv, ":", 2)
			if len(parts) != 2 {
				continue
			}
			switch parts[0] {
			case "product":
				dev.Product = parts[1]
			case "model":
				dev.Model = strings.ReplaceAll(parts[1], "_", " ")
			case "transport_id":
				dev.TransportID = parts[1]
			}
		}
		if host, _, err := net.SplitHostPort(serial); err == nil && net.ParseIP(host) != nil {
			dev.IPAddress = host
		}
		devices = append(devices, dev)
	}
	return devices
}

func inferConnectionType(serial string) string {
	if strings.Contains(serial, "._adb-tls-connect._tcp") || strings.Contains(serial, "._adb._tcp") {
		return "wifi"
	}
	if host, port, err := net.SplitHostPort(serial); err == nil && host != "" && port != "" {
		if net.ParseIP(host) != nil || strings.Contains(host, ".") {
			return "wifi"
		}
	}
	return "usb"
}
