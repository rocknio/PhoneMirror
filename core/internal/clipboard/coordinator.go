package clipboard

import (
	"crypto/sha256"
	"encoding/hex"
	"sync"
	"sync/atomic"
	"time"
)

// Kind identifies whether a SET_CLIPBOARD operation originated from host clipboard sync or internal IME injection.
type Kind int

const (
	KindSyncHost Kind = iota + 1
	KindInternalIME
)

type pendingEntry struct {
	kind Kind
	hash string
	ts   time.Time
}

// HostUpdateEvent is emitted when genuine device clipboard text should be written to the host OS clipboard.
type HostUpdateEvent struct {
	SessionID string
	Serial    string
	Text      string
	Hash      string
}

// Coordinator enforces bidirectional clipboard sync with anti-loop deduplication and strict IME anti-pollution isolation.
type Coordinator struct {
	seq atomic.Uint64

	mu               sync.Mutex
	lastHostHash     string
	lastHostText     string
	pendingSeq       map[uint64]pendingEntry
	imeSuppressCache map[string]time.Time // hash -> expiresAt
	sessionSync      map[string]bool      // sessionID -> clipboardSync enabled
	imeSuppressTTL   time.Duration
	nowFn            func() time.Time
	onDeviceToHost   func(HostUpdateEvent)
}

// NewCoordinator constructs a ClipboardCoordinator with a default 3-second IME suppression window.
func NewCoordinator(onDeviceToHost func(HostUpdateEvent)) *Coordinator {
	return &Coordinator{
		pendingSeq:       make(map[uint64]pendingEntry),
		imeSuppressCache: make(map[string]time.Time),
		sessionSync:      make(map[string]bool),
		imeSuppressTTL:   3 * time.Second,
		nowFn:            time.Now,
		onDeviceToHost:   onDeviceToHost,
	}
}

// HashText returns the lowercase hex SHA-256 digest of text.
func HashText(text string) string {
	sum := sha256.Sum256([]byte(text))
	return hex.EncodeToString(sum[:])
}

// SetSessionSync updates whether automatic Host<->Device clipboard sync is active for a session.
// Turning this off never blocks internal Chinese IME commit injection.
func (c *Coordinator) SetSessionSync(sessionID string, enabled bool) {
	c.mu.Lock()
	c.sessionSync[sessionID] = enabled
	c.mu.Unlock()
}

// RemoveSession removes per-session sync state on close.
func (c *Coordinator) RemoveSession(sessionID string) {
	c.mu.Lock()
	delete(c.sessionSync, sessionID)
	c.mu.Unlock()
}

// IsSessionSyncEnabled reports whether clipboard auto-sync is enabled for a session.
func (c *Coordinator) IsSessionSyncEnabled(sessionID string) bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.sessionSync[sessionID]
}

// PrepareHostSync records a host clipboard update and returns a unique sequence number to send via SET_CLIPBOARD(paste=false).
// Returns ok=false if the text is empty or identical to the last known host hash (prevents A->B->A loops).
func (c *Coordinator) PrepareHostSync(text, providedHash string) (seq uint64, hash string, ok bool) {
	return c.PrepareHostSyncWithForce(text, providedHash, false)
}

// PrepareHostSyncWithForce behaves like PrepareHostSync, and when force=true allocates a fresh sequence even if hash matches lastHostHash
// (used when a user explicitly pastes after an internal IME commit overwrote the phone's clipboard).
func (c *Coordinator) PrepareHostSyncWithForce(text, providedHash string, force bool) (seq uint64, hash string, ok bool) {
	if text == "" {
		return 0, "", false
	}
	h := providedHash
	if h == "" {
		h = HashText(text)
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	c.pruneLocked()
	if !force && h == c.lastHostHash {
		return 0, h, false
	}
	c.lastHostHash = h
	c.lastHostText = text
	seq = c.seq.Add(1)
	c.pendingSeq[seq] = pendingEntry{
		kind: KindSyncHost,
		hash: h,
		ts:   c.nowFn(),
	}
	return seq, h, true
}

// PreparePreflightSync returns the latest host clipboard text and a fresh sequence for pre-paste synchronization.
// Even if already synced previously, this guarantees the device clipboard holds the host content before Ctrl+V
// (for example, after an internal IME commit overwrote the phone's clipboard).
func (c *Coordinator) PreparePreflightSync() (seq uint64, text string, ok bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.lastHostText == "" {
		return 0, "", false
	}
	seq = c.seq.Add(1)
	c.pendingSeq[seq] = pendingEntry{
		kind: KindSyncHost,
		hash: c.lastHostHash,
		ts:   c.nowFn(),
	}
	return seq, c.lastHostText, true
}

// PrepareIMEInject allocates an isolated sequence for Chinese/Unicode IME commit via SET_CLIPBOARD(paste=true).
// Critically, it NEVER mutates lastHostHash and adds the text hash to imeSuppressCache so the phone's echo never pollutes the host clipboard.
func (c *Coordinator) PrepareIMEInject(text string) (seq uint64, hash string) {
	h := HashText(text)
	seq = c.seq.Add(1)
	now := c.nowFn()
	c.mu.Lock()
	c.pruneLocked()
	c.pendingSeq[seq] = pendingEntry{
		kind: KindInternalIME,
		hash: h,
		ts:   now,
	}
	c.imeSuppressCache[h] = now.Add(c.imeSuppressTTL)
	c.mu.Unlock()
	return seq, h
}

// HandleDeviceAck processes DEVICE_MSG_TYPE_ACK_CLIPBOARD(seq).
func (c *Coordinator) HandleDeviceAck(seq uint64) Kind {
	c.mu.Lock()
	defer c.mu.Unlock()
	entry, ok := c.pendingSeq[seq]
	if !ok {
		return 0
	}
	delete(c.pendingSeq, seq)
	return entry.kind
}

// HandleDeviceClipboard processes DEVICE_MSG_TYPE_CLIPBOARD(text) emitted by a phone session.
// Returns true iff the event was forwarded to the host clipboard callback.
func (c *Coordinator) HandleDeviceClipboard(sessionID, serial, text string) bool {
	if text == "" {
		return false
	}
	h := HashText(text)
	now := c.nowFn()

	c.mu.Lock()
	c.pruneLocked()

	// Invariant 1: Never overwrite host clipboard with our own internal IME injection echo.
	if exp, suppressed := c.imeSuppressCache[h]; suppressed && now.Before(exp) {
		delete(c.imeSuppressCache, h)
		c.mu.Unlock()
		return false
	}

	// Invariant 2: Respect per-session clipboard auto-sync toggle.
	if !c.sessionSync[sessionID] {
		c.mu.Unlock()
		return false
	}

	// Invariant 3: Deduplicate against current host clipboard to prevent A->B->A ping-pong.
	if h == c.lastHostHash {
		c.mu.Unlock()
		return false
	}

	c.lastHostHash = h
	c.lastHostText = text
	cb := c.onDeviceToHost
	c.mu.Unlock()

	if cb != nil {
		cb(HostUpdateEvent{
			SessionID: sessionID,
			Serial:    serial,
			Text:      text,
			Hash:      h,
		})
	}
	return true
}

func (c *Coordinator) pruneLocked() {
	now := c.nowFn()
	for h, exp := range c.imeSuppressCache {
		if !now.Before(exp) {
			delete(c.imeSuppressCache, h)
		}
	}
	for seq, entry := range c.pendingSeq {
		if now.Sub(entry.ts) > 15*time.Second {
			delete(c.pendingSeq, seq)
		}
	}
}
