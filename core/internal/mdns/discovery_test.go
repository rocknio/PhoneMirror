package mdns

import (
	"encoding/binary"
	"net"
	"testing"
	"time"
)

func buildMockMDNSResponse(t *testing.T, serviceInstance, targetHost, ipv4 string, port uint16) []byte {
	t.Helper()
	var pkt []byte
	hdr := make([]byte, 12)
	binary.BigEndian.PutUint16(hdr[2:4], 0x8400) // Response
	binary.BigEndian.PutUint16(hdr[6:8], 2)      // 2 Answer records: SRV + A
	pkt = append(pkt, hdr...)

	// SRV record
	instName, err := encodeDNSName(serviceInstance)
	if err != nil {
		t.Fatal(err)
	}
	targetName, err := encodeDNSName(targetHost)
	if err != nil {
		t.Fatal(err)
	}
	pkt = append(pkt, instName...)
	srvMeta := make([]byte, 10)
	binary.BigEndian.PutUint16(srvMeta[0:2], dnsTypeSRV)
	binary.BigEndian.PutUint16(srvMeta[2:4], 1)
	binary.BigEndian.PutUint32(srvMeta[4:8], 120)
	binary.BigEndian.PutUint16(srvMeta[8:10], uint16(6+len(targetName)))
	pkt = append(pkt, srvMeta...)
	srvBody := make([]byte, 6)
	binary.BigEndian.PutUint16(srvBody[4:6], port)
	pkt = append(pkt, srvBody...)
	pkt = append(pkt, targetName...)

	// A record
	pkt = append(pkt, targetName...)
	aMeta := make([]byte, 10)
	binary.BigEndian.PutUint16(aMeta[0:2], dnsTypeA)
	binary.BigEndian.PutUint16(aMeta[2:4], 1)
	binary.BigEndian.PutUint32(aMeta[4:8], 120)
	binary.BigEndian.PutUint16(aMeta[8:10], 4)
	pkt = append(pkt, aMeta...)
	pkt = append(pkt, net.ParseIP(ipv4).To4()...)
	return pkt
}

func TestDiscoveryHandlePacketAndExpiry(t *testing.T) {
	d := NewDiscovery()
	now := time.Now()

	q, err := BuildPTRQuery(ServiceTLSConnect)
	if err != nil || len(q) < 16 {
		t.Fatalf("BuildPTRQuery failed: err=%v len=%d", err, len(q))
	}

	pkt1 := buildMockMDNSResponse(t, "adb-XYZ123._adb-tls-connect._tcp.local.", "Android.local.", "192.168.10.22", 38451)
	if !d.HandlePacket(pkt1, now) {
		t.Fatalf("expected packet 1 to update discovered list")
	}

	pkt2 := buildMockMDNSResponse(t, "studio-PAIR._adb-tls-pairing._tcp.local.", "Phone2.local.", "192.168.10.25", 41233)
	if !d.HandlePacket(pkt2, now) {
		t.Fatalf("expected packet 2 to update discovered list")
	}

	devs := d.Devices()
	if len(devs) != 2 {
		t.Fatalf("expected 2 discovered devices, got %+v", devs)
	}
	if devs[0].ServiceType != "connect" || devs[0].Address != "192.168.10.22:38451" {
		t.Fatalf("unexpected connect device: %+v", devs[0])
	}
	if devs[1].ServiceType != "pairing" || devs[1].Address != "192.168.10.25:41233" {
		t.Fatalf("unexpected pairing device: %+v", devs[1])
	}

	// Expire entries past TTL.
	if !d.pruneExpired(now.Add(60 * time.Second)) {
		t.Fatalf("expected stale entries to be pruned")
	}
	if len(d.Devices()) != 0 {
		t.Fatalf("expected 0 devices after expiry")
	}

	// Unrelated mDNS packet after expiry MUST NOT resurrect expired devices (R1C-016).
	unrelated := buildMockMDNSResponse(t, "printer._ipp._tcp.local.", "Printer.local.", "192.168.10.99", 631)
	if d.HandlePacket(unrelated, now.Add(65*time.Second)) {
		t.Fatalf("unrelated mDNS packet must not resurrect expired devices")
	}
	if len(d.Devices()) != 0 {
		t.Fatalf("expected 0 devices after unrelated packet, got %+v", d.Devices())
	}

	// RFC 6762 goodbye packet (TTL == 0) removes device immediately.
	pktLive := buildMockMDNSResponse(t, "adb-LIVE._adb-tls-connect._tcp.local.", "Live.local.", "192.168.10.33", 40001)
	if !d.HandlePacket(pktLive, now.Add(70*time.Second)) || len(d.Devices()) != 1 {
		t.Fatalf("expected live device to be registered")
	}
	goodbye := buildMockMDNSGoodbye(t, "adb-LIVE._adb-tls-connect._tcp.local.", "Live.local.", 40001)
	if !d.HandlePacket(goodbye, now.Add(71*time.Second)) || len(d.Devices()) != 0 {
		t.Fatalf("expected TTL=0 goodbye packet to remove device immediately, got %+v", d.Devices())
	}
}

func buildMockMDNSGoodbye(t *testing.T, serviceInstance, targetHost string, port uint16) []byte {
	t.Helper()
	var pkt []byte
	hdr := make([]byte, 12)
	binary.BigEndian.PutUint16(hdr[2:4], 0x8400)
	binary.BigEndian.PutUint16(hdr[6:8], 1) // 1 Answer SRV record with TTL=0
	pkt = append(pkt, hdr...)

	instName, err := encodeDNSName(serviceInstance)
	if err != nil {
		t.Fatal(err)
	}
	targetName, err := encodeDNSName(targetHost)
	if err != nil {
		t.Fatal(err)
	}
	pkt = append(pkt, instName...)
	srvMeta := make([]byte, 10)
	binary.BigEndian.PutUint16(srvMeta[0:2], dnsTypeSRV)
	binary.BigEndian.PutUint16(srvMeta[2:4], 1)
	binary.BigEndian.PutUint32(srvMeta[4:8], 0) // TTL = 0 goodbye
	binary.BigEndian.PutUint16(srvMeta[8:10], uint16(6+len(targetName)))
	pkt = append(pkt, srvMeta...)
	srvBody := make([]byte, 6)
	binary.BigEndian.PutUint16(srvBody[4:6], port)
	pkt = append(pkt, srvBody...)
	pkt = append(pkt, targetName...)
	return pkt
}
