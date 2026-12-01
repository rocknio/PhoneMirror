package adb

import "testing"

func TestMediaClassificationAndSafePath(t *testing.T) {
	if kind, mime, ok := ClassifyMediaExtension("IMG_20261130.JPG"); !ok || kind != "image" || mime != "image/jpeg" {
		t.Fatalf("unexpected image classification: %q %q %v", kind, mime, ok)
	}
	if kind, mime, ok := ClassifyMediaExtension("VID_001.mp4"); !ok || kind != "video" || mime != "video/mp4" {
		t.Fatalf("unexpected video classification: %q %q %v", kind, mime, ok)
	}
	if _, _, ok := ClassifyMediaExtension("notes.pdf"); ok {
		t.Fatalf("expected non-media extension to be rejected")
	}

	if clean, ok := IsSafeMediaPath("/sdcard/DCIM/Camera/a.jpg"); !ok || clean != "/sdcard/DCIM/Camera/a.jpg" {
		t.Fatalf("expected valid /sdcard path, got %q %v", clean, ok)
	}
	for _, bad := range []string{"/etc/passwd", "/sdcard/../../etc/passwd", "/data/system/users/0"} {
		if _, ok := IsSafeMediaPath(bad); ok {
			t.Fatalf("expected unsafe media path %q to be rejected", bad)
		}
	}

	rawMeta := `
Row: 0 _id=1000011699, _data=/storage/emulated/0/DCIM/Camera/VID_20261120_140737.mp4, duration=25205
Row: 1 _id=1000011716, _data=/storage/emulated/0/Pictures/WeiXin/wx_camera_1795249644376.mp4, duration=18321
`
	parsed := ParseMediaStoreVideoMeta(rawMeta)
	if len(parsed) != 2 {
		t.Fatalf("expected 2 video meta rows, got %d: %+v", len(parsed), parsed)
	}
	v1 := parsed["/sdcard/DCIM/Camera/VID_20261120_140737.mp4"]
	if v1.mediaID != "1000011699" || v1.durationMs != 25205 {
		t.Fatalf("unexpected parsed video meta: %+v", v1)
	}
}
