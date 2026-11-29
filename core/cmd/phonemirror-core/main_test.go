package main

import (
	"bufio"
	"encoding/json"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
	"time"
)

func TestBinaryStartupHandshakeAuthAndStdinEOFExit(t *testing.T) {
	binPath := filepath.Join(t.TempDir(), "phonemirror-core-test")
	buildCmd := exec.Command("go", "build", "-o", binPath, ".")
	buildCmd.Env = append(os.Environ(), "CGO_ENABLED=0")
	if out, err := buildCmd.CombinedOutput(); err != nil {
		t.Fatalf("failed to build binary: %v\n%s", err, string(out))
	}

	const tok = "aabbccddeeff00112233445566778899"
	cmd := exec.Command(binPath, "--listen=127.0.0.1:0", "--log-level=error")
	cmd.Env = append(os.Environ(), "PHONEMIRROR_AUTH_TOKEN="+tok, "ANDROID_ADB_SERVER_PORT=1")

	stdinPipe, err := cmd.StdinPipe()
	if err != nil {
		t.Fatal(err)
	}
	stdoutPipe, err := cmd.StdoutPipe()
	if err != nil {
		t.Fatal(err)
	}
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	defer func() {
		_ = cmd.Process.Kill()
	}()

	scanner := bufio.NewScanner(stdoutPipe)
	if !scanner.Scan() {
		t.Fatalf("did not receive ready handshake line from stdout: %v", scanner.Err())
	}
	var hs readyHandshake
	if err := json.Unmarshal(scanner.Bytes(), &hs); err != nil {
		t.Fatalf("invalid ready JSON %q: %v", scanner.Text(), err)
	}
	if hs.Status != "ready" || hs.Port <= 0 || hs.ProtocolVersion != 1 {
		t.Fatalf("unexpected ready handshake: %+v", hs)
	}

	// Unauthenticated health -> 401
	resp1, err := http.Get("http://" + hs.Addr + "/api/v1/health")
	if err != nil {
		t.Fatal(err)
	}
	resp1.Body.Close()
	if resp1.StatusCode != http.StatusUnauthorized {
		t.Fatalf("expected 401 without token, got %d", resp1.StatusCode)
	}

	// Authenticated health -> 200
	req, _ := http.NewRequest(http.MethodGet, "http://"+hs.Addr+"/api/v1/health", nil)
	req.Header.Set("Authorization", "Bearer "+tok)
	resp2, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	resp2.Body.Close()
	if resp2.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 with valid token, got %d", resp2.StatusCode)
	}

	// Closing stdin must trigger graceful exit within 2s (prevents orphan processes).
	_ = stdinPipe.Close()
	exitCh := make(chan error, 1)
	go func() {
		exitCh <- cmd.Wait()
	}()
	select {
	case err := <-exitCh:
		if err != nil {
			t.Fatalf("expected clean exit on stdin EOF, got %v", err)
		}
	case <-time.After(3 * time.Second):
		t.Fatalf("phonemirror-core did not exit after stdin EOF")
	}
}
