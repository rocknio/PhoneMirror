package clipboard

import (
	"testing"
	"time"
)

func TestCoordinatorBidirectionalAndIMEAntiPollution(t *testing.T) {
	now := time.Unix(1_700_000_000, 0)
	var hostEvents []HostUpdateEvent

	coord := NewCoordinator(func(evt HostUpdateEvent) {
		hostEvents = append(hostEvents, evt)
	})
	coord.nowFn = func() time.Time { return now }
	coord.SetSessionSync("sess1", true)

	// 1. User copies "host-secret" on computer -> synced to phone.
	seq1, hash1, ok := coord.PrepareHostSync("host-secret", "")
	if !ok || seq1 != 1 || hash1 == "" {
		t.Fatalf("expected host sync ok, got seq=%d ok=%v", seq1, ok)
	}
	// Duplicate host copy must be deduplicated.
	if _, _, dup := coord.PrepareHostSync("host-secret", ""); dup {
		t.Fatalf("expected duplicate host clipboard update to be ignored")
	}

	// Phone echoes back the same text -> must NOT loop back to host!
	if coord.HandleDeviceClipboard("sess1", "DEV1", "host-secret") {
		t.Fatalf("expected echo of host-secret to be suppressed (anti-loop)")
	}
	if len(hostEvents) != 0 {
		t.Fatalf("expected 0 host events on echo, got %d", len(hostEvents))
	}

	// 2. User types Chinese via desktop IME -> PrepareIMEInject allocates isolated seq and NEVER touches lastHostHash.
	imeSeq, _ := coord.PrepareIMEInject("你好世界")
	if imeSeq != 2 {
		t.Fatalf("expected imeSeq=2, got %d", imeSeq)
	}
	// ACK arrives for internal IME.
	if kind := coord.HandleDeviceAck(imeSeq); kind != KindInternalIME {
		t.Fatalf("expected KindInternalIME ack, got %v", kind)
	}
	// Phone broadcasts DEVICE_MSG_TYPE_CLIPBOARD("你好世界") as a side effect of SET_CLIPBOARD(paste=true).
	// MUST BE SUPPRESSED so host clipboard still retains "host-secret"!
	if coord.HandleDeviceClipboard("sess1", "DEV1", "你好世界") {
		t.Fatalf("CRITICAL: internal IME text polluted host clipboard!")
	}
	if len(hostEvents) != 0 {
		t.Fatalf("expected 0 host events after IME commit, got %d", len(hostEvents))
	}

	// Preflight sync before Cmd+V must restore "host-secret" (not "你好世界") to the phone!
	preSeq, preText, preOK := coord.PreparePreflightSync()
	if !preOK || preSeq != 3 || preText != "host-secret" {
		t.Fatalf("expected preflight to restore 'host-secret', got ok=%v seq=%d text=%q", preOK, preSeq, preText)
	}

	// 3. Genuine copy on phone -> must forward to host clipboard.
	if !coord.HandleDeviceClipboard("sess1", "DEV1", "copied-on-phone") {
		t.Fatalf("expected genuine phone copy to sync to host")
	}
	if len(hostEvents) != 1 || hostEvents[0].Text != "copied-on-phone" {
		t.Fatalf("unexpected host event: %+v", hostEvents)
	}

	// 4. Pausing clipboard auto-sync stops Device->Host sync, while PrepareIMEInject still works.
	coord.SetSessionSync("sess1", false)
	if coord.HandleDeviceClipboard("sess1", "DEV1", "another-phone-copy") {
		t.Fatalf("expected Device->Host sync to be paused when clipboardSync=false")
	}
	imeSeq2, _ := coord.PrepareIMEInject("继续中文输入")
	if imeSeq2 == 0 {
		t.Fatalf("expected IME injection to keep working when clipboard sync is paused")
	}
	if coord.HandleDeviceClipboard("sess1", "DEV1", "继续中文输入") {
		t.Fatalf("expected IME text suppressed when sync paused")
	}

	// 5. After TTL expires, if user explicitly copies the same Chinese text on phone while sync is re-enabled, it syncs normally.
	coord.SetSessionSync("sess1", true)
	now = now.Add(5 * time.Second)
	if !coord.HandleDeviceClipboard("sess1", "DEV1", "继续中文输入") {
		t.Fatalf("expected genuine phone copy after IME TTL to sync to host")
	}
}
