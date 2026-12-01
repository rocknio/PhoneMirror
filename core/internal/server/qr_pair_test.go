package server

import "testing"

func TestParseADBMdnsServicesForQRPairing(t *testing.T) {
	raw := `
studio-deadbeef12	_adb-tls-pairing._tcp	192.168.0.110:37421
adb-9PH67DKVXKJRFEMN-rITtU5	_adb-tls-connect._tcp	192.168.0.110:41235
other-phone	_adb-tls-connect._tcp	192.168.0.99:40001
`
	if got := parseADBMdnsServiceAddr(raw, "_adb-tls-pairing._tcp", "studio-deadbeef12"); got != "192.168.0.110:37421" {
		t.Fatalf("expected pairing addr 192.168.0.110:37421, got %q", got)
	}
	if got := parseADBMdnsConnectByIP(raw, "192.168.0.110"); got != "192.168.0.110:41235" {
		t.Fatalf("expected connect addr 192.168.0.110:41235, got %q", got)
	}
}
