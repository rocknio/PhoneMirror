package mdns

import (
	"context"
	"encoding/binary"
	"errors"
	"fmt"
	"net"
	"sort"
	"strings"
	"sync"
	"time"
)

const (
	mdnsMulticastAddr = "224.0.0.251:5353"
	ServiceTLSConnect = "_adb-tls-connect._tcp.local."
	ServiceTLSPairing = "_adb-tls-pairing._tcp.local."

	dnsTypeA   = 1
	dnsTypePTR = 12
	dnsTypeTXT = 16
	dnsTypeSRV = 33
)

// DiscoveredDevice represents an Android wireless ADB service discovered over mDNS.
type DiscoveredDevice struct {
	InstanceName string `json:"instanceName"`
	ServiceType  string `json:"serviceType"` // "connect" or "pairing"
	Host         string `json:"host"`
	IP           string `json:"ip"`
	Port         int    `json:"port"`
	Address      string `json:"address"`
	LastSeenUnix int64  `json:"lastSeenUnix"`
}

// Discovery browses LAN mDNS records for Android 11+ wireless debugging services.
type Discovery struct {
	mu        sync.RWMutex
	devices   map[string]DiscoveredDevice
	srvMap    map[string]srvRecord
	hostIPMap map[string]string
	listeners map[int]func([]DiscoveredDevice)
	nextID    int
	ttl       time.Duration
}

type srvRecord struct {
	serviceType string
	targetHost  string
	port        int
	seenAt      time.Time
}

// NewDiscovery creates a pure-Go mDNS browser for wireless ADB services.
func NewDiscovery() *Discovery {
	return &Discovery{
		devices:   make(map[string]DiscoveredDevice),
		srvMap:    make(map[string]srvRecord),
		hostIPMap: make(map[string]string),
		listeners: make(map[int]func([]DiscoveredDevice)),
		ttl:       45 * time.Second,
	}
}

// Subscribe registers a callback invoked when discovered LAN devices change.
func (d *Discovery) Subscribe(fn func([]DiscoveredDevice)) func() {
	d.mu.Lock()
	id := d.nextID
	d.nextID++
	d.listeners[id] = fn
	d.mu.Unlock()
	return func() {
		d.mu.Lock()
		delete(d.listeners, id)
		d.mu.Unlock()
	}
}

// Devices returns a deterministic snapshot of currently active mDNS-discovered endpoints.
func (d *Discovery) Devices() []DiscoveredDevice {
	d.mu.RLock()
	out := make([]DiscoveredDevice, 0, len(d.devices))
	for _, dev := range d.devices {
		out = append(out, dev)
	}
	d.mu.RUnlock()
	sort.Slice(out, func(i, j int) bool {
		if out[i].ServiceType != out[j].ServiceType {
			return out[i].ServiceType < out[j].ServiceType
		}
		return out[i].Address < out[j].Address
	})
	return out
}

// Run starts active mDNS querying and multicast listening until ctx is canceled.
func (d *Discovery) Run(ctx context.Context) {
	gaddr, err := net.ResolveUDPAddr("udp4", mdnsMulticastAddr)
	if err != nil {
		return
	}

	conn, err := net.ListenMulticastUDP("udp4", nil, gaddr)
	if err != nil {
		// Fallback to ephemeral unicast UDP socket so active mDNS queries still work on restricted networks.
		conn, err = net.ListenUDP("udp4", &net.UDPAddr{IP: net.IPv4zero, Port: 0})
		if err != nil {
			return
		}
	}
	defer conn.Close()

	_ = conn.SetReadBuffer(256 * 1024)

	done := make(chan struct{})
	go func() {
		select {
		case <-ctx.Done():
			_ = conn.Close()
		case <-done:
		}
	}()
	defer close(done)

	// Send periodic PTR queries and expire stale entries.
	go func() {
		sendQueries := func() {
			for _, svc := range []string{ServiceTLSConnect, ServiceTLSPairing} {
				if pkt, err := BuildPTRQuery(svc); err == nil {
					_, _ = conn.WriteToUDP(pkt, gaddr)
				}
			}
		}
		sendQueries()
		queryTicker := time.NewTicker(8 * time.Second)
		pruneTicker := time.NewTicker(10 * time.Second)
		defer queryTicker.Stop()
		defer pruneTicker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-queryTicker.C:
				sendQueries()
			case <-pruneTicker.C:
				if d.pruneExpired(time.Now()) {
					d.notify()
				}
			}
		}
	}()

	buf := make([]byte, 65535)
	for {
		n, _, rErr := conn.ReadFromUDP(buf)
		if rErr != nil {
			if ctx.Err() != nil {
				return
			}
			continue
		}
		if d.HandlePacket(buf[:n], time.Now()) {
			d.notify()
		}
	}
}

func (d *Discovery) notify() {
	snap := d.Devices()
	d.mu.RLock()
	cbs := make([]func([]DiscoveredDevice), 0, len(d.listeners))
	for _, fn := range d.listeners {
		cbs = append(cbs, fn)
	}
	d.mu.RUnlock()
	for _, fn := range cbs {
		fn(snap)
	}
}

func (d *Discovery) pruneExpired(now time.Time) bool {
	d.mu.Lock()
	defer d.mu.Unlock()
	changed := false
	for k, dev := range d.devices {
		if now.Sub(time.Unix(dev.LastSeenUnix, 0)) > d.ttl {
			delete(d.devices, k)
			delete(d.srvMap, k)
			changed = true
		}
	}
	for k, srv := range d.srvMap {
		if now.Sub(srv.seenAt) > d.ttl {
			delete(d.srvMap, k)
		}
	}
	// Garbage-collect hostIPMap entries no longer referenced by any active SRV record.
	referencedHosts := make(map[string]struct{}, len(d.srvMap))
	for _, srv := range d.srvMap {
		referencedHosts[strings.ToLower(srv.targetHost)] = struct{}{}
	}
	for h := range d.hostIPMap {
		if _, ok := referencedHosts[h]; !ok {
			delete(d.hostIPMap, h)
		}
	}
	return changed
}

// HandlePacket parses a raw DNS/mDNS UDP packet and updates discovered wireless ADB devices.
// Returns true if the visible device set changed.
func (d *Discovery) HandlePacket(pkt []byte, now time.Time) bool {
	records, err := parseDNSRecords(pkt)
	if err != nil || len(records) == 0 {
		return false
	}

	d.mu.Lock()
	defer d.mu.Unlock()

	changed := false
	touchedInstances := make(map[string]struct{})
	touchedHosts := make(map[string]struct{})

	for _, rec := range records {
		switch rec.rtype {
		case dnsTypeA:
			hostKey := strings.ToLower(rec.name)
			if rec.ttl == 0 {
				delete(d.hostIPMap, hostKey)
				for inst, srv := range d.srvMap {
					if strings.ToLower(srv.targetHost) == hostKey {
						delete(d.srvMap, inst)
						if _, existed := d.devices[inst]; existed {
							delete(d.devices, inst)
							changed = true
						}
					}
				}
				continue
			}
			if len(rec.rdata) == 4 {
				ip := net.IP(rec.rdata).String()
				d.hostIPMap[hostKey] = ip
				touchedHosts[hostKey] = struct{}{}
			}

		case dnsTypeSRV:
			svcType := classifyService(rec.name)
			if svcType == "" {
				continue
			}
			// RFC 6762 mDNS goodbye packet (TTL == 0): remove device immediately.
			if rec.ttl == 0 {
				delete(d.srvMap, rec.name)
				if _, existed := d.devices[rec.name]; existed {
					delete(d.devices, rec.name)
					changed = true
				}
				continue
			}
			if len(rec.rdata) >= 6 {
				port := int(binary.BigEndian.Uint16(rec.rdata[4:6]))
				target, _, err := decodeDNSName(pkt, rec.rdataOffset+6)
				if err != nil {
					continue
				}
				d.srvMap[rec.name] = srvRecord{
					serviceType: svcType,
					targetHost:  target,
					port:        port,
					seenAt:      now,
				}
				touchedInstances[rec.name] = struct{}{}
			}
		}
	}

	// Only re-evaluate instances whose SRV or target host A record appeared in this packet.
	for inst, srv := range d.srvMap {
		hostKey := strings.ToLower(srv.targetHost)
		_, instTouched := touchedInstances[inst]
		_, hostTouched := touchedHosts[hostKey]
		if !instTouched && !hostTouched {
			continue
		}
		if now.Sub(srv.seenAt) > d.ttl {
			continue
		}
		ip, ok := d.hostIPMap[hostKey]
		if !ok || ip == "" || srv.port <= 0 {
			continue
		}
		addr := net.JoinHostPort(ip, fmt.Sprintf("%d", srv.port))
		shortName := strings.SplitN(inst, ".", 2)[0]
		nextDev := DiscoveredDevice{
			InstanceName: shortName,
			ServiceType:  srv.serviceType,
			Host:         strings.TrimSuffix(srv.targetHost, "."),
			IP:           ip,
			Port:         srv.port,
			Address:      addr,
			LastSeenUnix: srv.seenAt.Unix(),
		}
		prev, exists := d.devices[inst]
		if !exists || prev.Address != nextDev.Address || prev.ServiceType != nextDev.ServiceType {
			changed = true
		}
		d.devices[inst] = nextDev
	}
	return changed
}

func classifyService(fqdn string) string {
	lower := strings.ToLower(fqdn)
	if strings.Contains(lower, "_adb-tls-connect._tcp") {
		return "connect"
	}
	if strings.Contains(lower, "_adb-tls-pairing._tcp") {
		return "pairing"
	}
	return ""
}

// BuildPTRQuery constructs an mDNS PTR query packet for the given service name.
func BuildPTRQuery(serviceFQDN string) ([]byte, error) {
	qname, err := encodeDNSName(serviceFQDN)
	if err != nil {
		return nil, err
	}
	pkt := make([]byte, 12+len(qname)+4)
	// Header: ID=0, Flags=0, QDCOUNT=1
	binary.BigEndian.PutUint16(pkt[4:6], 1)
	copy(pkt[12:], qname)
	off := 12 + len(qname)
	binary.BigEndian.PutUint16(pkt[off:off+2], dnsTypePTR)
	binary.BigEndian.PutUint16(pkt[off+2:off+4], 1) // IN class
	return pkt, nil
}

func encodeDNSName(name string) ([]byte, error) {
	trimmed := strings.TrimSuffix(strings.TrimSpace(name), ".")
	if trimmed == "" {
		return nil, errors.New("empty DNS name")
	}
	labels := strings.Split(trimmed, ".")
	var out []byte
	for _, lbl := range labels {
		if len(lbl) == 0 || len(lbl) > 63 {
			return nil, fmt.Errorf("invalid DNS label %q", lbl)
		}
		out = append(out, byte(len(lbl)))
		out = append(out, []byte(lbl)...)
	}
	out = append(out, 0)
	return out, nil
}

type dnsRecord struct {
	name        string
	rtype       uint16
	ttl         uint32
	rdata       []byte
	rdataOffset int
}

func parseDNSRecords(pkt []byte) ([]dnsRecord, error) {
	if len(pkt) < 12 {
		return nil, errors.New("packet too short")
	}
	qdCount := int(binary.BigEndian.Uint16(pkt[4:6]))
	anCount := int(binary.BigEndian.Uint16(pkt[6:8]))
	nsCount := int(binary.BigEndian.Uint16(pkt[8:10]))
	arCount := int(binary.BigEndian.Uint16(pkt[10:12]))

	off := 12
	for i := 0; i < qdCount; i++ {
		_, nextOff, err := decodeDNSName(pkt, off)
		if err != nil || nextOff+4 > len(pkt) {
			return nil, errors.New("truncated DNS question")
		}
		off = nextOff + 4
	}

	totalRR := anCount + nsCount + arCount
	records := make([]dnsRecord, 0, totalRR)
	for i := 0; i < totalRR; i++ {
		name, nextOff, err := decodeDNSName(pkt, off)
		if err != nil || nextOff+10 > len(pkt) {
			break
		}
		rtype := binary.BigEndian.Uint16(pkt[nextOff : nextOff+2])
		ttl := binary.BigEndian.Uint32(pkt[nextOff+4 : nextOff+8])
		rdlen := int(binary.BigEndian.Uint16(pkt[nextOff+8 : nextOff+10]))
		rdataOff := nextOff + 10
		if rdataOff+rdlen > len(pkt) {
			break
		}
		records = append(records, dnsRecord{
			name:        name,
			rtype:       rtype,
			ttl:         ttl,
			rdata:       pkt[rdataOff : rdataOff+rdlen],
			rdataOffset: rdataOff,
		})
		off = rdataOff + rdlen
	}
	return records, nil
}

func decodeDNSName(pkt []byte, offset int) (string, int, error) {
	var labels []string
	jumped := false
	endOffset := offset
	seen := 0

	for {
		if offset >= len(pkt) {
			return "", 0, errors.New("DNS name out of bounds")
		}
		seen++
		if seen > 128 {
			return "", 0, errors.New("DNS pointer loop")
		}
		length := int(pkt[offset])
		if length == 0 {
			if !jumped {
				endOffset = offset + 1
			}
			break
		}
		if length&0xC0 == 0xC0 {
			if offset+1 >= len(pkt) {
				return "", 0, errors.New("truncated DNS pointer")
			}
			ptr := int(binary.BigEndian.Uint16(pkt[offset:offset+2]) & 0x3FFF)
			if !jumped {
				endOffset = offset + 2
				jumped = true
			}
			offset = ptr
			continue
		}
		offset++
		if offset+length > len(pkt) {
			return "", 0, errors.New("truncated DNS label")
		}
		labels = append(labels, string(pkt[offset:offset+length]))
		offset += length
		if !jumped {
			endOffset = offset
		}
	}
	return strings.Join(labels, ".") + ".", endOffset, nil
}
