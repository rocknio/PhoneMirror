package scrcpy

import (
	"strings"
	"testing"
)

func TestParseListAppsAndEncodersOutput(t *testing.T) {
	rawApps := `
[server] INFO: List of apps:
 * Settings                       com.android.settings
 - WeChat                         com.tencent.mm
 - Bilibili                       tv.danmaku.bili
 * Files                          com.android.documentsui
 - WeChat                         com.tencent.mm
`
	apps := ParseListAppsOutput(rawApps)
	if len(apps) != 4 {
		t.Fatalf("expected 4 deduplicated apps, got %d: %+v", len(apps), apps)
	}
	// User apps sorted first alphabetically, then system apps
	if apps[0].Package != "tv.danmaku.bili" || apps[0].System {
		t.Fatalf("expected user app Bilibili first, got %+v", apps[0])
	}
	if apps[1].Package != "com.tencent.mm" || apps[1].System {
		t.Fatalf("expected user app WeChat second, got %+v", apps[1])
	}
	if !apps[2].System || !apps[3].System {
		t.Fatalf("expected system apps after user apps, got %+v", apps[2:])
	}

	rawEnc := `
[server] INFO: List of video encoders:
    --video-codec=h264 --video-encoder='c2.mtk.avc.encoder'
    --video-codec=h264 --video-encoder='c2.android.avc.encoder'
    --video-codec=h265 --video-encoder='c2.mtk.hevc.encoder' (hw)
    --video-codec=h265 --video-encoder='c2.android.hevc.encoder' (sw)
    --video-codec=av1 --video-encoder='c2.android.av1.encoder'
`
	encs := ParseListEncodersOutput(rawEnc)
	if len(encs) != 5 {
		t.Fatalf("expected 5 encoders, got %d: %+v", len(encs), encs)
	}
	if !encs[0].Hardware || encs[0].Name != "c2.mtk.avc.encoder" {
		t.Fatalf("expected hw h264 encoder first, got %+v", encs[0])
	}
	if encs[1].Hardware {
		t.Fatalf("expected c2.android.avc.encoder marked software, got %+v", encs[1])
	}
}

func TestBuildServerCommandWithAudioDupVirtualDisplayAndEncoder(t *testing.T) {
	cmd := BuildServerCommand(LaunchOptions{
		Serial:         "DEV1",
		ServerVersion:  "3.3.4",
		VideoCodec:     "h264",
		VideoEncoder:   "c2.qti.avc.encoder",
		MaxSize:        1600,
		MaxFps:         60,
		VideoBitRate:   6_000_000,
		AudioEnabled:   true,
		AudioDup:       true,
		StayAwake:      true,
		NewDisplaySpec: "1080x1920/320",
		StartApp:       "+com.tencent.mm",
	}, "1234abcd")

	for _, want := range []string{
		"video_encoder=c2.qti.avc.encoder",
		"audio=true",
		"audio_source=playback",
		"audio_dup=true",
		"new_display=1080x1920/320",
	} {
		if !strings.Contains(cmd, want) {
			t.Fatalf("expected command to contain %q, got:\n%s", want, cmd)
		}
	}
	// scrcpy v3.x has no start_app server option (unknown options are silently ignored):
	// the app is launched via the TYPE_START_APP control message instead, so it must NOT
	// appear on the command line.
	if strings.Contains(cmd, "start_app") {
		t.Fatalf("command must not contain the unsupported start_app option, got:\n%s", cmd)
	}
}
