import crypto from 'node:crypto'

export interface HostClipboardAdapter {
  readText(): string
  writeText(text: string): void
}

export interface HostClipboardSyncTarget {
  pushHostClipboard(text: string, hash: string, targetSessionId?: string, force?: boolean): Promise<void>
}

export function sha256Hex(text: string): string {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex')
}

/**
 * Coordinates host OS clipboard polling and anti-loop writeback with Go Core.
 * - Separates lastObservedHash (host clipboard state) from lastPushedHash (confirmed pushed to Go Core)
 *   so pressing Cmd/Ctrl+V immediately after opening a mirror window still delivers pre-existing host clipboard text.
 * - Never writes back echoes of text received from the phone.
 * - Respects per-session clipboardSync pause flag on pollOnce, applyFromDevice, and flushBeforePaste.
 */
export class ClipboardBridge {
  private readonly adapter: HostClipboardAdapter
  private readonly target: HostClipboardSyncTarget
  private timer: NodeJS.Timeout | null = null
  private activeSyncSessions = new Set<string>()
  private lastObservedHash = ''
  private lastPushedHash = ''
  private lastWrittenHash = ''
  private inflightPush: Promise<void> | null = null

  constructor(adapter: HostClipboardAdapter, target: HostClipboardSyncTarget) {
    this.adapter = adapter
    this.target = target
  }

  setSessionSyncActive(sessionId: string, enabled: boolean): void {
    if (enabled) {
      this.activeSyncSessions.add(sessionId)
    } else {
      this.activeSyncSessions.delete(sessionId)
    }
    this.updatePollingState()
  }

  removeSession(sessionId: string): void {
    this.activeSyncSessions.delete(sessionId)
    this.updatePollingState()
  }

  isSessionSyncActive(sessionId: string): boolean {
    return this.activeSyncSessions.has(sessionId)
  }

  private updatePollingState(): void {
    if (this.activeSyncSessions.size > 0 && !this.timer) {
      // Record initial baseline so pre-existing clipboard isn't blindly broadcast until changed or pasted,
      // while leaving lastPushedHash empty so flushBeforePaste() pushes it on first Cmd/Ctrl+V.
      const current = this.adapter.readText()
      if (current) {
        this.lastObservedHash = sha256Hex(current)
      }
      this.timer = setInterval(() => {
        void this.pollOnce()
      }, 250)
    } else if (this.activeSyncSessions.size === 0 && this.timer) {
      clearInterval(this.timer)
      this.timer = null
    }
  }

  /**
   * Called when Go Core emits `device_clipboard_changed` (after Go Core has filtered internal IME commits).
   */
  applyFromDevice(text: string, providedHash?: string): boolean {
    if (!text || this.activeSyncSessions.size === 0) return false
    const hash = providedHash || sha256Hex(text)
    if (hash === this.lastObservedHash || hash === this.lastWrittenHash) {
      return false
    }
    this.lastWrittenHash = hash
    this.lastObservedHash = hash
    this.lastPushedHash = hash
    this.adapter.writeText(text)
    return true
  }

  /**
   * Reads host clipboard and pushes to Go Core if changed since last observation.
   */
  async pollOnce(targetSessionId?: string): Promise<boolean> {
    if (targetSessionId) {
      if (!this.activeSyncSessions.has(targetSessionId)) return false
    } else if (this.activeSyncSessions.size === 0) {
      return false
    }

    const text = this.adapter.readText()
    if (!text) return false
    const hash = sha256Hex(text)
    if (hash === this.lastObservedHash || hash === this.lastWrittenHash) {
      return false
    }
    this.lastObservedHash = hash
    const push = this.target
      .pushHostClipboard(text, hash, targetSessionId, false)
      .then(() => {
        this.lastPushedHash = hash
      })
      .catch(() => {
        // Transient failure: reset hashes so the next poll retries cleanly.
        if (this.lastObservedHash === hash) {
          this.lastObservedHash = ''
        }
      })
    this.inflightPush = push
    await push
    return true
  }

  /**
   * Pre-paste sync barrier invoked right before Cmd/Ctrl+V.
   * Respects the session's clipboardSync toggle; when active, guarantees the latest host clipboard text
   * has reached Go Core (using force=true when needed so pre-existing clipboard or post-IME clipboard works).
   */
  async flushBeforePaste(targetSessionId: string): Promise<void> {
    if (!this.activeSyncSessions.has(targetSessionId)) {
      return
    }
    const text = this.adapter.readText()
    if (!text) return
    const hash = sha256Hex(text)
    if (hash !== this.lastPushedHash) {
      this.lastObservedHash = hash
      const p = this.target
        .pushHostClipboard(text, hash, targetSessionId, true)
        .then(() => {
          this.lastPushedHash = hash
        })
        .catch(() => {
          if (this.lastObservedHash === hash) {
            this.lastObservedHash = ''
          }
        })
      this.inflightPush = p
      await Promise.race([p, new Promise((resolve) => setTimeout(resolve, 80))])
      return
    }
    if (this.inflightPush) {
      await Promise.race([this.inflightPush, new Promise((resolve) => setTimeout(resolve, 80))])
    }
  }

  dispose(): void {
    if (this.timer) {
      clearInterval(this.timer)
      this.timer = null
    }
    this.activeSyncSessions.clear()
  }
}
