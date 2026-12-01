import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import WebSocket from 'ws'
import { ClipboardBridge, sha256Hex } from './clipboard-bridge'
import { ConfigStore, sanitizeDevicePreference } from './config-store'
import { safelyCloseWebSocket } from './core-client'
import { writeUniqueScreenshotFile } from './screenshot-file'
import { isTrustedAppUrl, PRODUCTION_CSP, withSingleCSPHeader } from './security'
import { compareSemver } from './updater'

describe('ClipboardBridge anti-loop, pre-existing first paste & pause isolation', () => {
  it('writes genuine device clipboard to host, pushes pre-existing host clipboard on first Cmd+V, and respects pause (R1DM-008)', async () => {
    let hostClipboard = 'pre-existing-host-copy'
    const pushed: Array<{ text: string; hash: string; target?: string; force?: boolean }> = []

    const bridge = new ClipboardBridge(
      {
        readText: () => hostClipboard,
        writeText: (txt) => {
          hostClipboard = txt
        }
      },
      {
        pushHostClipboard: async (text, hash, targetSessionId, force) => {
          pushed.push({ text, hash, target: targetSessionId, force })
        }
      }
    )

    bridge.setSessionSyncActive('sess_1', true)

    // First Cmd/Ctrl+V immediately after opening mirror MUST push pre-existing host clipboard (lastPushedHash != lastObservedHash)
    await bridge.flushBeforePaste('sess_1')
    expect(pushed.length).toBe(1)
    expect(pushed[0].text).toBe('pre-existing-host-copy')
    expect(pushed[0].force).toBe(true)

    // Genuine phone copy -> written to host OS clipboard
    expect(bridge.applyFromDevice('copied-on-android')).toBe(true)
    expect(hostClipboard).toBe('copied-on-android')

    // Subsequent poll sees same hash -> MUST NOT bounce back to Go Core!
    expect(await bridge.pollOnce()).toBe(false)
    expect(pushed.length).toBe(1)

    // Duplicate device event -> ignored
    expect(bridge.applyFromDevice('copied-on-android', sha256Hex('copied-on-android'))).toBe(false)

    // User copies on host and immediately presses Cmd+V before 250ms poll fires -> flushBeforePaste syncs it
    hostClipboard = 'fresh-desktop-copy'
    await bridge.flushBeforePaste('sess_1')
    expect(pushed.length).toBe(2)
    expect(pushed[1].text).toBe('fresh-desktop-copy')
    expect(pushed[1].target).toBe('sess_1')

    // When sync is paused, device updates, pollOnce(sessionId), and flushBeforePaste(sessionId) are ALL suppressed
    bridge.setSessionSyncActive('sess_1', false)
    expect(bridge.applyFromDevice('paused-phone-copy')).toBe(false)
    hostClipboard = 'copied-while-paused'
    expect(await bridge.pollOnce('sess_1')).toBe(false)
    await bridge.flushBeforePaste('sess_1')
    expect(pushed.length).toBe(2)

    bridge.dispose()
  })
})

describe('safelyCloseWebSocket & unique screenshot filename collision avoidance', () => {
  it('terminates a CONNECTING ws without throwing unhandled error event (R1DM-004)', async () => {
    const ws = new WebSocket('ws://127.0.0.1:1')
    expect(() => safelyCloseWebSocket(ws)).not.toThrow()
    await new Promise((r) => setTimeout(r, 40))
  })

  it('allocates distinct filenames when saving multiple screenshots in the same millisecond (R1DM-014)', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pm-shot-'))
    try {
      const fixed = new Date(2026, 10, 28, 12, 0, 0, 500)
      const p1 = writeUniqueScreenshotFile(dir, 'Pixel 8', Buffer.from('png1'), fixed)
      const p2 = writeUniqueScreenshotFile(dir, 'Pixel 8', Buffer.from('png2'), fixed)
      expect(p1).not.toBe(p2)
      expect(fs.readFileSync(p1, 'utf8')).toBe('png1')
      expect(fs.readFileSync(p2, 'utf8')).toBe('png2')
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('ConfigStore persistence & sanitization', () => {
  it('persists general and per-device preferences atomically and clamps invalid values', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pm-cfg-'))
    try {
      const store1 = new ConfigStore(tmpDir)
      store1.updateGeneral({
        language: 'zh-CN',
        theme: 'dark',
        muteUnfocusedAudio: true,
        screenshotMode: 'clipboard'
      })
      store1.updateDevicePref('HW_DEV_01', {
        preset: 'high_quality',
        volume: 5.5, // clamped to 1.0
        screenOffOnMirror: true,
        inputMode: 'uhid'
      })

      const store2 = new ConfigStore(tmpDir)
      expect(store2.getGeneral().language).toBe('zh-CN')
      expect(store2.getGeneral().muteUnfocusedAudio).toBe(true)
      expect(store2.getGeneral().screenshotMode).toBe('clipboard')

      const pref = store2.getDevicePref('HW_DEV_01')
      expect(pref.preset).toBe('high_quality')
      expect(pref.volume).toBe(1)
      expect(pref.screenOffOnMirror).toBe(true)
      expect(pref.inputMode).toBe('uhid')
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })
})

describe('security URL allowlist & CSP header deduplication (R2DM-002 / R2DM-003)', () => {
  it('allows only exact renderer index.html in production and exact origin in dev mode', () => {
    const expectedIndex = '/Applications/PhoneMirror.app/Contents/Resources/app.asar/out/renderer/index.html'

    // Production file:// exact match with hash route allowed
    expect(isTrustedAppUrl(`file://${expectedIndex}#/mirror/sess_1`, expectedIndex, undefined, 'darwin')).toBe(true)

    // Arbitrary local HTML file MUST be rejected!
    expect(isTrustedAppUrl('file:///tmp/evil.html', expectedIndex, undefined, 'darwin')).toBe(false)
    expect(isTrustedAppUrl('https://evil.example.com/', expectedIndex, undefined, 'darwin')).toBe(false)

    // Dev server origin exact match allowed; port-prefix and subdomain spoofs rejected
    const devUrl = 'http://localhost:5173'
    expect(isTrustedAppUrl('http://localhost:5173/#/dashboard', expectedIndex, devUrl, 'darwin')).toBe(true)
    expect(isTrustedAppUrl('http://localhost:51730/#/dashboard', expectedIndex, devUrl, 'darwin')).toBe(false)
    expect(isTrustedAppUrl('http://localhost:5173.attacker.test/', expectedIndex, devUrl, 'darwin')).toBe(false)
  })

  it('deduplicates case-insensitive Content-Security-Policy headers cleanly', () => {
    const merged = withSingleCSPHeader(
      { 'content-security-policy': ["default-src 'none'"], 'X-Test': ['1'] },
      PRODUCTION_CSP
    )
    expect(merged['content-security-policy']).toBeUndefined()
    expect(merged['Content-Security-Policy']).toEqual([PRODUCTION_CSP])
    expect(merged['X-Test']).toEqual(['1'])
    expect(PRODUCTION_CSP).toContain('ws://127.0.0.1:*')
    expect(PRODUCTION_CSP).toContain('data:')
    expect(PRODUCTION_CSP).toContain('blob:')
  })

  it('sanitizes v0.2 device preferences (audioRoute, customQuality, ghostOpacity) and compares semver cleanly', () => {
    const p = sanitizeDevicePreference({
      preset: 'custom',
      audioRoute: 'both',
      ghostOpacity: 0.1,
      customQuality: { maxSize: 1600, maxFps: 90, videoBitRate: 12_000_000 }
    })
    expect(p.preset).toBe('custom')
    expect(p.audioRoute).toBe('both')
    expect(p.audioEnabled).toBe(true)
    expect(p.ghostOpacity).toBe(0.25) // clamped to minimum
    expect(p.customQuality).toEqual({ maxSize: 1600, maxFps: 90, videoBitRate: 12_000_000 })

    expect(compareSemver('0.2.0', '0.1.0')).toBeGreaterThan(0)
    expect(compareSemver('v0.1.0', '0.1.0')).toBe(0)
    expect(compareSemver('0.1.0', '0.1.1')).toBeLessThan(0)
  })
})
