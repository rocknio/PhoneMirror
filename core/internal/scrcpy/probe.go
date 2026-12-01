package scrcpy

import (
	"context"
	"fmt"
	"net/http"
	"regexp"
	"sort"
	"strings"
	"time"

	"github.com/phonemirror/core/internal/adb"
	"github.com/phonemirror/core/internal/errs"
)

// InstalledApp describes a launchable Android application returned by scrcpy-server `list_apps=true`.
type InstalledApp struct {
	Name    string `json:"name"`
	Package string `json:"package"`
	System  bool   `json:"system"`
}

// DeviceEncoder describes a hardware or software video encoder reported by `list_encoders=true`.
type DeviceEncoder struct {
	Codec    string `json:"codec"`    // "h264", "h265", "av1"
	Name     string `json:"name"`     // e.g. "c2.qti.hevc.encoder"
	Hardware bool   `json:"hardware"` // true unless software/omx.google/c2.android
}

var (
	// Matches scrcpy v3.x list_apps lines:
	//  * Settings                       com.android.settings
	//  - WeChat                         com.tencent.mm
	appLineRe = regexp.MustCompile(`^\s*([*-])\s+(.+?)\s+([a-zA-Z0-9_]+(?:\.[a-zA-Z0-9_]+)+)\s*$`)

	// Matches scrcpy v3.x list_encoders lines:
	//  --video-codec=h264 --video-encoder='c2.mtk.avc.encoder'
	//  --video-codec=h265 --video-encoder=c2.qti.hevc.encoder (hw)
	encoderLineRe = regexp.MustCompile(`--video-codec=([a-z0-9]+)\s+--video-encoder='?([^'\s(]+)'?(.*)`)
)

// ParseListAppsOutput parses stdout of `scrcpy-server list_apps=true`.
func ParseListAppsOutput(raw string) []InstalledApp {
	seen := make(map[string]struct{})
	var apps []InstalledApp
	for _, line := range strings.Split(raw, "\n") {
		m := appLineRe.FindStringSubmatch(line)
		if len(m) != 4 {
			continue
		}
		pkg := strings.TrimSpace(m[3])
		if _, dup := seen[pkg]; dup {
			continue
		}
		seen[pkg] = struct{}{}
		apps = append(apps, InstalledApp{
			System:  m[1] == "*",
			Name:    strings.TrimSpace(m[2]),
			Package: pkg,
		})
	}
	// Sort user apps first, then alphabetically by display name.
	sort.Slice(apps, func(i, j int) bool {
		if apps[i].System != apps[j].System {
			return !apps[i].System
		}
		return strings.ToLower(apps[i].Name) < strings.ToLower(apps[j].Name)
	})
	return apps
}

// ParseListEncodersOutput parses stdout of `scrcpy-server list_encoders=true`.
func ParseListEncodersOutput(raw string) []DeviceEncoder {
	seen := make(map[string]struct{})
	var out []DeviceEncoder
	for _, line := range strings.Split(raw, "\n") {
		m := encoderLineRe.FindStringSubmatch(line)
		if len(m) < 3 {
			continue
		}
		codec := strings.ToLower(strings.TrimSpace(m[1]))
		if codec != "h264" && codec != "h265" && codec != "av1" {
			continue
		}
		name := strings.TrimSpace(m[2])
		key := codec + "|" + name
		if _, dup := seen[key]; dup {
			continue
		}
		seen[key] = struct{}{}
		lowerName := strings.ToLower(name)
		rest := strings.ToLower(m[3])
		isSw := strings.Contains(rest, "(sw)") ||
			strings.HasPrefix(lowerName, "c2.android.") ||
			strings.HasPrefix(lowerName, "omx.google.") ||
			strings.Contains(lowerName, ".sw.")
		out = append(out, DeviceEncoder{
			Codec:    codec,
			Name:     name,
			Hardware: !isSw,
		})
	}
	return out
}

// ListInstalledApps runs scrcpy-server with `list_apps=true` and returns all launchable apps.
func ListInstalledApps(ctx context.Context, client *adb.Client, serial, jarPath, serverVer string) ([]InstalledApp, error) {
	if serverVer == "" {
		serverVer = "3.3.4"
	}
	scid := generateSCID()
	remoteJar := RemoteServerJarPathForSCID(scid)
	if err := PushServerJar(ctx, client, serial, jarPath, remoteJar); err != nil {
		return nil, err
	}
	defer func() {
		cleanCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 3*time.Second)
		defer cancel()
		_, _ = client.Shell(cleanCtx, serial, "rm -f "+adb.POSIXQuote(remoteJar))
	}()

	cmd := fmt.Sprintf("CLASSPATH=%s app_process / com.genymobile.scrcpy.Server %s log_level=info list_apps=true cleanup=false", remoteJar, serverVer)
	out, err := client.Shell(ctx, serial, cmd)
	if err != nil {
		return nil, errs.Wrap(errs.CodeInternal, http.StatusBadGateway, "failed to list installed apps on device", err)
	}
	return ParseListAppsOutput(out), nil
}

// ListVideoEncoders runs scrcpy-server with `list_encoders=true` and returns available video encoders.
func ListVideoEncoders(ctx context.Context, client *adb.Client, serial, jarPath, serverVer string) ([]DeviceEncoder, error) {
	if serverVer == "" {
		serverVer = "3.3.4"
	}
	scid := generateSCID()
	remoteJar := RemoteServerJarPathForSCID(scid)
	if err := PushServerJar(ctx, client, serial, jarPath, remoteJar); err != nil {
		return nil, err
	}
	defer func() {
		cleanCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 3*time.Second)
		defer cancel()
		_, _ = client.Shell(cleanCtx, serial, "rm -f "+adb.POSIXQuote(remoteJar))
	}()

	cmd := fmt.Sprintf("CLASSPATH=%s app_process / com.genymobile.scrcpy.Server %s log_level=info list_encoders=true cleanup=false", remoteJar, serverVer)
	out, err := client.Shell(ctx, serial, cmd)
	if err != nil {
		return nil, errs.Wrap(errs.CodeInternal, http.StatusBadGateway, "failed to probe video encoders on device", err)
	}
	return ParseListEncodersOutput(out), nil
}
