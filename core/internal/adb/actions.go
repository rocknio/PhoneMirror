package adb

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/phonemirror/core/internal/errs"
)

var pngSignature = []byte{0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A}

// ScanMediaFiles broadcasts MEDIA_SCANNER_SCAN_FILE for pushed files so Gallery and File Manager detect them immediately.
func (c *Client) ScanMediaFiles(ctx context.Context, serial string, remotePaths []string) error {
	if len(remotePaths) == 0 {
		return nil
	}
	// Batch commands in chunks to avoid shell command-line length limits.
	const batchSize = 20
	for i := 0; i < len(remotePaths); i += batchSize {
		end := i + batchSize
		if end > len(remotePaths) {
			end = len(remotePaths)
		}
		cmds := make([]string, 0, end-i)
		for _, p := range remotePaths[i:end] {
			uri := "file://" + p
			cmds = append(cmds, "am broadcast -a android.intent.action.MEDIA_SCANNER_SCAN_FILE -d "+POSIXQuote(uri)+" >/dev/null 2>&1")
		}
		if _, err := c.Shell(ctx, serial, strings.Join(cmds, "; ")); err != nil {
			return err
		}
	}
	return nil
}

// InstallAPK uploads an APK to /data/local/tmp and installs it with `pm install -r -t`, always cleaning up the temp file.
// progress receives integer percentage values from 0..100 (0..70 upload, 70..100 install).
func (c *Client) InstallAPK(ctx context.Context, serial, apkPath string, onPercent func(percent int, stage string)) error {
	if !strings.HasSuffix(strings.ToLower(strings.TrimSpace(apkPath)), ".apk") {
		return errs.New(errs.CodeInvalidRequest, http.StatusBadRequest, "file must have .apk extension")
	}

	var rnd [6]byte
	_, _ = rand.Read(rnd[:])
	remoteTmp := fmt.Sprintf("/data/local/tmp/phonemirror_%s.apk", hex.EncodeToString(rnd[:]))

	if onPercent != nil {
		onPercent(0, "uploading")
	}
	err := c.PushFile(ctx, serial, apkPath, remoteTmp, 0o644, func(sent, total int64) {
		if onPercent != nil && total > 0 {
			pct := int((sent * 70) / total)
			if pct > 70 {
				pct = 70
			}
			onPercent(pct, "uploading")
		}
	})
	if err != nil {
		return errs.Wrap(errs.CodeApkInstallFailed, http.StatusBadGateway, "failed to upload APK to device", err)
	}

	defer func() {
		cleanCtx, cleanCancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
		defer cleanCancel()
		_, _ = c.Shell(cleanCtx, serial, "rm -f "+POSIXQuote(remoteTmp))
	}()

	if onPercent != nil {
		onPercent(75, "installing")
	}
	out, err := c.Shell(ctx, serial, "pm install -r -t "+POSIXQuote(remoteTmp))
	if err != nil {
		return errs.Wrap(errs.CodeApkInstallFailed, http.StatusBadGateway, "failed to execute pm install", err)
	}

	trimmed := strings.TrimSpace(out)
	if !strings.Contains(trimmed, "Success") {
		reason := extractInstallFailureReason(trimmed)
		return errs.New(errs.CodeApkInstallFailed, http.StatusBadRequest, fmt.Sprintf("APK install failed: %s", reason)).
			WithDetails(map[string]any{"rawOutput": trimmed})
	}
	if onPercent != nil {
		onPercent(100, "completed")
	}
	return nil
}

func extractInstallFailureReason(output string) string {
	for _, line := range strings.Split(output, "\n") {
		line = strings.TrimSpace(line)
		if strings.HasPrefix(line, "Failure") {
			return line
		}
	}
	if output == "" {
		return "unknown package manager error"
	}
	return output
}

// Screenshot captures a lossless PNG screenshot directly via `exec:screencap -p`.
func (c *Client) Screenshot(ctx context.Context, serial string) ([]byte, error) {
	data, err := c.ExecBinary(ctx, serial, "screencap -p")
	if err != nil {
		return nil, errs.Wrap(errs.CodeScreenshotFailed, http.StatusBadGateway, "failed to capture screenshot from device", err)
	}
	if len(data) < len(pngSignature) || !bytes.Equal(data[:len(pngSignature)], pngSignature) {
		return nil, errs.New(errs.CodeScreenshotFailed, http.StatusBadGateway, "device returned invalid PNG data from screencap")
	}
	return data, nil
}
