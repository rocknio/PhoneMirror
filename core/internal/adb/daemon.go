package adb

import (
	"context"
	"fmt"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"time"

	"github.com/phonemirror/core/internal/errs"
)

// EnsureDaemon checks if an ADB daemon is already running on the configured port (zero-intrusion reuse).
// Only when no daemon is reachable does it start one using priority: customPath -> system PATH/ANDROID_HOME -> bundledPath.
func (c *Client) EnsureDaemon(ctx context.Context) (DaemonStatus, error) {
	probeCtx, cancel := context.WithTimeout(ctx, 400*time.Millisecond)
	v, err := c.HostVersion(probeCtx)
	cancel()
	if err == nil {
		c.mu.Lock()
		if c.source == "none" {
			c.source = "existing"
		}
		c.version = v
		status := DaemonStatus{
			Connected: true,
			Source:    c.source,
			Path:      c.resolvedBin,
			Port:      c.port,
			Version:   v,
		}
		c.mu.Unlock()
		return status, nil
	}

	binPath, source, err := c.resolveAdbBinary()
	if err != nil {
		return DaemonStatus{Connected: false, Source: "none", Port: c.Port()}, err
	}

	if err := c.startDaemonProcess(ctx, binPath); err != nil {
		return DaemonStatus{Connected: false, Source: source, Path: binPath, Port: c.Port()},
			errs.Wrap(errs.CodeAdbDaemonFailed, http.StatusServiceUnavailable, "failed to start ADB daemon", err).
				WithDetails(map[string]any{"path": binPath, "source": source, "port": c.Port()})
	}

	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		select {
		case <-ctx.Done():
			return DaemonStatus{Connected: false, Source: source, Path: binPath, Port: c.Port()}, ctx.Err()
		default:
		}
		pCtx, pCancel := context.WithTimeout(ctx, 300*time.Millisecond)
		ver, pErr := c.HostVersion(pCtx)
		pCancel()
		if pErr == nil {
			c.mu.Lock()
			c.source = source
			c.resolvedBin = binPath
			c.version = ver
			status := DaemonStatus{
				Connected: true,
				Source:    source,
				Path:      binPath,
				Port:      c.port,
				Version:   ver,
			}
			c.mu.Unlock()
			return status, nil
		}
		time.Sleep(150 * time.Millisecond)
	}

	return DaemonStatus{Connected: false, Source: source, Path: binPath, Port: c.Port()},
		errs.New(errs.CodeAdbDaemonFailed, http.StatusServiceUnavailable, "ADB daemon did not become ready within 5s").
			WithDetails(map[string]any{"path": binPath, "source": source, "port": c.Port()})
}

func (c *Client) resolveAdbBinary() (string, string, error) {
	c.mu.RLock()
	customPath := c.customPath
	bundledPath := c.bundledPath
	c.mu.RUnlock()

	if customPath != "" {
		if info, err := os.Stat(customPath); err == nil && !info.IsDir() {
			return customPath, "custom", nil
		}
	}

	// System PATH lookup
	if path, err := exec.LookPath("adb"); err == nil {
		return path, "system", nil
	}

	// ANDROID_HOME / ANDROID_SDK_ROOT fallback
	exeName := "adb"
	if runtime.GOOS == "windows" {
		exeName = "adb.exe"
	}
	for _, envVar := range []string{"ANDROID_HOME", "ANDROID_SDK_ROOT"} {
		if sdk := strings.TrimSpace(os.Getenv(envVar)); sdk != "" {
			candidate := filepath.Join(sdk, "platform-tools", exeName)
			if info, err := os.Stat(candidate); err == nil && !info.IsDir() {
				return candidate, "system", nil
			}
		}
	}

	// macOS default Android SDK path fallback
	if runtime.GOOS == "darwin" {
		if home, err := os.UserHomeDir(); err == nil {
			candidate := filepath.Join(home, "Library", "Android", "sdk", "platform-tools", "adb")
			if info, err := os.Stat(candidate); err == nil && !info.IsDir() {
				return candidate, "system", nil
			}
		}
	}

	if bundledPath != "" {
		if info, err := os.Stat(bundledPath); err == nil && !info.IsDir() {
			return bundledPath, "bundled", nil
		}
	}

	return "", "none", errs.New(
		errs.CodeAdbNotFound,
		http.StatusFailedDependency,
		"no running ADB daemon found and no adb binary available in custom path, system PATH, or bundled resources",
	)
}

func (c *Client) startDaemonProcess(ctx context.Context, binPath string) error {
	cmdCtx, cancel := context.WithTimeout(ctx, 8*time.Second)
	defer cancel()

	cmd := exec.CommandContext(cmdCtx, binPath, "start-server")
	cmd.Env = append(os.Environ(), fmt.Sprintf("ANDROID_ADB_SERVER_PORT=%s", strconv.Itoa(c.Port())))
	configureDetachedProcess(cmd)
	out, err := cmd.CombinedOutput()
	if err != nil {
		return fmt.Errorf("%w: %s", err, strings.TrimSpace(string(out)))
	}
	return nil
}
