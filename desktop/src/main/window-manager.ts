import { BrowserWindow, globalShortcut, screen } from 'electron'
import path from 'node:path'
import { formatMirrorTitle } from '../shared/device-display'
import type {
  Device,
  DevicePreference,
  MirrorBootstrap,
  SessionSummary
} from '../shared/types'
import {
  computeRotatedBounds,
  computeToolbarPinBounds,
  computeWindowSizeForVideo,
  constrainResizeBounds,
  MIRROR_MIN_CANVAS_WIDTH,
  MIRROR_PINNED_TOOLBAR_WIDTH,
  MIRROR_TITLEBAR_HEIGHT,
  type ResizeEdge
} from '../shared/window-geometry'
import type { ConfigStore } from './config-store'

interface MirrorEntry {
  sessionId: string
  serial: string
  deviceKey: string
  device: Device
  window: BrowserWindow
  videoWidth: number
  videoHeight: number
  toolbarPinned: boolean
  isAppWindow: boolean
  appPackage?: string
  ghostMode: boolean
  ghostOpacity: number
  prevAlwaysOnTop: boolean
  bootstrap: MirrorBootstrap
  persistTimer: NodeJS.Timeout | null
  flushPersist: () => void
}

export interface ActiveMirrorDescriptor {
  sessionId: string
  serial: string
  deviceKey: string
  device: Device
}

export interface WindowManagerCallbacks {
  onMirrorClosed: (sessionId: string, serial: string, deviceKey: string) => void
  onMirrorFocusChanged: (sessionId: string, focused: boolean) => void
  isAppQuitting: () => boolean
}

function getPreloadPath(): string {
  return path.join(__dirname, '../preload/index.js')
}

function loadRoute(win: BrowserWindow, hashRoute: string): void {
  const devUrl = process.env['ELECTRON_RENDERER_URL']
  if (devUrl) {
    void win.loadURL(`${devUrl}#${hashRoute}`)
  } else {
    void win.loadFile(path.join(__dirname, '../renderer/index.html'), { hash: hashRoute })
  }
}

export class WindowManager {
  private readonly configStore: ConfigStore
  private readonly callbacks: WindowManagerCallbacks
  private dashboardWin: BrowserWindow | null = null
  private mirrors = new Map<string, MirrorEntry>()
  private manuallyClosedAt = new Map<string, number>() // serial -> epoch ms (5s cooldown)
  private ghostHotkeyRegistered = false

  private syncGhostGlobalShortcut(): void {
    const anyGhost = Array.from(this.mirrors.values()).some((m) => m.ghostMode && !m.window.isDestroyed())
    const accelerator = process.platform === 'darwin' ? 'CommandOrControl+Shift+G' : 'Alt+Shift+G'
    if (anyGhost && !this.ghostHotkeyRegistered) {
      try {
        globalShortcut.register(accelerator, () => {
          for (const entry of this.mirrors.values()) {
            if (entry.ghostMode && !entry.window.isDestroyed()) {
              this.setMirrorGhostMode(entry.sessionId, false)
            }
          }
        })
        this.ghostHotkeyRegistered = true
      } catch {
        // ignore if shortcut occupied
      }
    } else if (!anyGhost && this.ghostHotkeyRegistered) {
      try {
        globalShortcut.unregister(accelerator)
      } catch {
        // ignore
      }
      this.ghostHotkeyRegistered = false
    }
  }

  constructor(configStore: ConfigStore, callbacks: WindowManagerCallbacks) {
    this.configStore = configStore
    this.callbacks = callbacks
  }

  getDashboardWindow(): BrowserWindow | null {
    return this.dashboardWin && !this.dashboardWin.isDestroyed() ? this.dashboardWin : null
  }

  getMirrorCount(): number {
    return this.mirrors.size
  }

  listActiveMirrors(): ActiveMirrorDescriptor[] {
    const out: ActiveMirrorDescriptor[] = []
    for (const entry of this.mirrors.values()) {
      if (!entry.window.isDestroyed()) {
        out.push({
          sessionId: entry.sessionId,
          serial: entry.serial,
          deviceKey: entry.deviceKey,
          device: entry.device
        })
      }
    }
    return out
  }

  focusMirrorForSerial(serial: string, appPackage?: string): string | null {
    for (const entry of this.mirrors.values()) {
      const sameTarget = appPackage
        ? entry.serial === serial && entry.appPackage === appPackage
        : entry.serial === serial && !entry.isAppWindow
      if (sameTarget && !entry.window.isDestroyed()) {
        if (entry.window.isMinimized()) entry.window.restore()
        entry.window.show()
        entry.window.focus()
        return entry.sessionId
      }
    }
    return null
  }

  canAutoOpenForSerial(serial: string): boolean {
    if (this.mirrors.size > 0) return false
    const closedAt = this.manuallyClosedAt.get(serial)
    if (closedAt && Date.now() - closedAt < 5000) {
      return false
    }
    return true
  }

  createOrShowDashboard(): BrowserWindow {
    if (this.dashboardWin && !this.dashboardWin.isDestroyed()) {
      if (this.dashboardWin.isMinimized()) this.dashboardWin.restore()
      this.dashboardWin.show()
      this.dashboardWin.focus()
      return this.dashboardWin
    }

    const isMac = process.platform === 'darwin'
    const isWin = process.platform === 'win32'

    const win = new BrowserWindow({
      width: 880,
      height: 620,
      minWidth: 720,
      minHeight: 520,
      title: 'PhoneMirror',
      show: false,
      backgroundColor: '#0f172a',
      ...(isMac
        ? {
            titleBarStyle: 'hiddenInset' as const,
            trafficLightPosition: { x: 14, y: 14 },
            vibrancy: 'sidebar' as const
          }
        : {}),
      ...(isWin ? { backgroundMaterial: 'mica' as const } : {}),
      webPreferences: {
        preload: getPreloadPath(),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        webSecurity: true,
        allowRunningInsecureContent: false
      }
    })

    win.once('ready-to-show', () => {
      win.show()
    })

    win.on('close', (e) => {
      if (!this.callbacks.isAppQuitting() && this.configStore.getGeneral().closeToTray) {
        e.preventDefault()
        win.hide()
      }
    })

    win.on('closed', () => {
      if (this.dashboardWin === win) {
        this.dashboardWin = null
      }
    })

    loadRoute(win, '/dashboard')
    this.dashboardWin = win
    return win
  }

  openMirrorWindow(
    sessionId: string,
    device: Device,
    session: SessionSummary,
    wsUrl: string
  ): BrowserWindow {
    const existing = this.mirrors.get(sessionId)
    if (existing && !existing.window.isDestroyed()) {
      existing.window.show()
      existing.window.focus()
      return existing.window
    }

    const pref = this.configStore.getDevicePref(device.deviceKey)
    const general = this.configStore.getGeneral()
    const isAppWindow = Boolean(session.appPackage)
    const videoW = session.width || (isAppWindow ? 720 : device.width || 1080)
    const videoH = session.height || (isAppWindow ? 1280 : device.height || 2400)

    // Pick target display BEFORE sizing so secondary/smaller monitors never overflow (R1DM-009).
    const savedX = !isAppWindow ? pref.windowBounds?.x : undefined
    const savedY = !isAppWindow ? pref.windowBounds?.y : undefined
    const targetDisplay =
      typeof savedX === 'number' && typeof savedY === 'number'
        ? screen.getDisplayNearestPoint({ x: savedX, y: savedY })
        : screen.getPrimaryDisplay()
    const workArea = targetDisplay.workArea

    const preferredHeight = isAppWindow
      ? Math.min(700, Math.floor(workArea.height * 0.76))
      : pref.windowBounds?.height ?? Math.min(780, Math.floor(workArea.height * 0.82))
    const toolbarDocked = true
    const initialSize = computeWindowSizeForVideo(videoW, videoH, preferredHeight, toolbarDocked, workArea)

    let x = savedX
    let y = savedY
    if (typeof x === 'number' && typeof y === 'number') {
      x = Math.max(workArea.x, Math.min(x, workArea.x + workArea.width - initialSize.width))
      y = Math.max(workArea.y, Math.min(y, workArea.y + workArea.height - initialSize.height))
    }

    const baseTitle = formatMirrorTitle(device, pref.alias)
    const winTitle = isAppWindow && session.appName ? `${session.appName} · ${baseTitle}` : baseTitle

    const win = new BrowserWindow({
      width: initialSize.width,
      height: initialSize.height,
      useContentSize: true,
      x,
      y,
      frame: false,
      resizable: true,
      maximizable: false,
      fullscreenable: false,
      alwaysOnTop: pref.alwaysOnTop,
      title: winTitle,
      backgroundColor: '#000000',
      show: false,
      webPreferences: {
        preload: getPreloadPath(),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        webSecurity: true,
        allowRunningInsecureContent: false
      }
    })

    const bootstrap: MirrorBootstrap = {
      sessionId,
      serial: device.serial,
      device,
      session,
      wsUrl,
      devicePref: pref,
      general,
      platform: process.platform
    }

    const doPersistBounds = (): void => {
      if (win.isDestroyed() || isAppWindow) return
      const b = win.getContentBounds()
      const isPortrait = entry.videoHeight >= entry.videoWidth
      const prev = this.configStore.getDevicePref(entry.deviceKey).windowBounds
      this.configStore.updateDevicePref(entry.deviceKey, {
        windowBounds: {
          x: b.x,
          y: b.y,
          height: isPortrait ? Math.max(260, b.height - MIRROR_TITLEBAR_HEIGHT) : prev?.height ?? 780
        }
      })
    }

    const entry: MirrorEntry = {
      sessionId,
      serial: device.serial,
      deviceKey: device.deviceKey,
      device,
      window: win,
      videoWidth: videoW,
      videoHeight: videoH,
      toolbarPinned: toolbarDocked,
      isAppWindow,
      appPackage: session.appPackage,
      ghostMode: false,
      ghostOpacity: pref.ghostOpacity ?? 0.65,
      prevAlwaysOnTop: pref.alwaysOnTop,
      bootstrap,
      persistTimer: null,
      flushPersist: () => {
        if (entry.persistTimer) {
          clearTimeout(entry.persistTimer)
          entry.persistTimer = null
        }
        doPersistBounds()
      }
    }
    this.mirrors.set(sessionId, entry)

    const applyNativeAspectRatio = (): void => {
      if (win.isDestroyed()) return
      const extraW = entry.toolbarPinned ? MIRROR_PINNED_TOOLBAR_WIDTH : 0
      const extraH = MIRROR_TITLEBAR_HEIGHT
      const ratio = Math.max(1, entry.videoWidth) / Math.max(1, entry.videoHeight)
      const minCanvasW = MIRROR_MIN_CANVAS_WIDTH
      const minCanvasH = Math.max(180, Math.round(minCanvasW / ratio))
      win.setMinimumSize(minCanvasW + extraW, minCanvasH + extraH)
      // Use native OS aspect-ratio lock (with chrome extraSize) on macOS so dragging edges never fights Cocoa coordinate systems.
      if (process.platform === 'darwin') {
        win.setAspectRatio(ratio, { width: extraW, height: extraH })
      }
    }

    win.once('ready-to-show', () => {
      applyNativeAspectRatio()
      win.show()
    })

    // On macOS, native win.setAspectRatio(ratio, extraSize) handles smooth aspect-locked resizing directly in AppKit.
    // On Windows/Linux, constrain via will-resize with opposite-edge anchoring and workArea clamping.
    if (process.platform !== 'darwin') {
      win.on('will-resize', (event, newBounds, details) => {
        const curr = win.getBounds()
        const wa = screen.getDisplayMatching(curr).workArea
        const edge = details?.edge as ResizeEdge | undefined
        const constrained = constrainResizeBounds(
          curr,
          newBounds,
          entry.videoWidth,
          entry.videoHeight,
          entry.toolbarPinned,
          wa,
          edge
        )
        if (
          Math.abs(constrained.width - newBounds.width) > 1 ||
          Math.abs(constrained.height - newBounds.height) > 1 ||
          Math.abs(constrained.x - newBounds.x) > 1 ||
          Math.abs(constrained.y - newBounds.y) > 1
        ) {
          event.preventDefault()
          win.setBounds(constrained, false)
        }
      })
    }

    const schedulePersistBounds = (): void => {
      if (entry.persistTimer) clearTimeout(entry.persistTimer)
      entry.persistTimer = setTimeout(() => {
        entry.persistTimer = null
        doPersistBounds()
      }, 300)
    }

    win.on('moved', schedulePersistBounds)
    win.on('resized', schedulePersistBounds)

    // Always read entry.sessionId dynamically so rebindMirrorSession() stays consistent across focus/close events!
    win.on('focus', () => {
      this.callbacks.onMirrorFocusChanged(entry.sessionId, true)
      if (!win.isDestroyed()) {
        win.webContents.send('mirror:focus-changed', { focused: true })
      }
    })

    win.on('blur', () => {
      this.callbacks.onMirrorFocusChanged(entry.sessionId, false)
      if (!win.isDestroyed()) {
        win.webContents.send('mirror:focus-changed', { focused: false })
      }
    })

    win.on('close', () => {
      entry.flushPersist()
    })

    win.on('closed', () => {
      if (entry.persistTimer) {
        clearTimeout(entry.persistTimer)
        entry.persistTimer = null
      }
      this.mirrors.delete(entry.sessionId)
      this.syncGhostGlobalShortcut()
      if (!this.callbacks.isAppQuitting()) {
        this.manuallyClosedAt.set(entry.serial, Date.now())
      }
      this.callbacks.onMirrorClosed(entry.sessionId, entry.serial, entry.deviceKey)
    })

    loadRoute(win, `/mirror/${encodeURIComponent(sessionId)}`)
    return win
  }

  /**
   * Rebinds an existing mirror window to a newly created Go Core session (used by H.265->H.264 fallback and Core crash recovery).
   */
  rebindMirrorSession(oldSessionId: string, newSession: SessionSummary, newWsUrl: string): boolean {
    const entry = this.mirrors.get(oldSessionId)
    if (!entry || entry.window.isDestroyed()) return false

    this.mirrors.delete(oldSessionId)
    entry.sessionId = newSession.sessionId
    entry.bootstrap = {
      ...entry.bootstrap,
      sessionId: newSession.sessionId,
      session: newSession,
      wsUrl: newWsUrl
    }
    this.mirrors.set(newSession.sessionId, entry)

    entry.window.webContents.send('mirror:core-restarted', {
      sessionId: newSession.sessionId,
      wsUrl: newWsUrl
    })
    return true
  }

  getMirrorBootstrap(sessionId: string): MirrorBootstrap | null {
    const entry = this.mirrors.get(sessionId)
    if (!entry) return null
    return {
      ...entry.bootstrap,
      devicePref: this.configStore.getDevicePref(entry.deviceKey),
      general: this.configStore.getGeneral()
    }
  }

  private syncMirrorAspectRatio(entry: MirrorEntry): void {
    if (entry.window.isDestroyed()) return
    const extraW = entry.toolbarPinned ? MIRROR_PINNED_TOOLBAR_WIDTH : 0
    const extraH = MIRROR_TITLEBAR_HEIGHT
    const ratio = Math.max(1, entry.videoWidth) / Math.max(1, entry.videoHeight)
    const minCanvasW = MIRROR_MIN_CANVAS_WIDTH
    const minCanvasH = Math.max(180, Math.round(minCanvasW / ratio))
    entry.window.setMinimumSize(minCanvasW + extraW, minCanvasH + extraH)
    if (process.platform === 'darwin') {
      entry.window.setAspectRatio(ratio, { width: extraW, height: extraH })
    }
  }

  updateMirrorVideoDimensions(sessionId: string, nextW: number, nextH: number): void {
    const entry = this.mirrors.get(sessionId)
    if (!entry || entry.window.isDestroyed() || nextW <= 0 || nextH <= 0) return
    if (entry.videoWidth === nextW && entry.videoHeight === nextH) return

    const prevW = entry.videoWidth
    const prevH = entry.videoHeight
    entry.videoWidth = nextW
    entry.videoHeight = nextH

    const curr = entry.window.getContentBounds()
    const wa = screen.getDisplayMatching(curr).workArea
    const nextBounds = computeRotatedBounds(curr, prevW, prevH, nextW, nextH, entry.toolbarPinned, wa)

    // On macOS, temporarily clear native aspect ratio lock before programmatic rotation resize so
    // AppKit doesn't fight the orientation swap, then re-apply the new ratio after bounds update.
    if (process.platform === 'darwin') {
      entry.window.setAspectRatio(0)
    }
    const extraW = entry.toolbarPinned ? MIRROR_PINNED_TOOLBAR_WIDTH : 0
    const extraH = MIRROR_TITLEBAR_HEIGHT
    const ratio = Math.max(1, nextW) / Math.max(1, nextH)
    const minCanvasH = Math.max(180, Math.round(MIRROR_MIN_CANVAS_WIDTH / ratio))
    entry.window.setMinimumSize(MIRROR_MIN_CANVAS_WIDTH + extraW, minCanvasH + extraH)
    entry.window.setContentBounds(nextBounds, true)
    if (process.platform === 'darwin') {
      entry.window.setAspectRatio(ratio, { width: extraW, height: extraH })
    }
  }

  setMirrorToolbarPinned(sessionId: string, pinned: boolean): void {
    const entry = this.mirrors.get(sessionId)
    if (!entry || entry.window.isDestroyed() || entry.toolbarPinned === pinned) return
    entry.toolbarPinned = pinned

    const curr = entry.window.getContentBounds()
    const wa = screen.getDisplayMatching(curr).workArea
    const nextBounds = computeToolbarPinBounds(curr, pinned, wa)
    this.syncMirrorAspectRatio(entry)
    entry.window.setContentBounds(nextBounds, true)
    this.configStore.updateDevicePref(entry.deviceKey, { toolbarPinned: pinned })
  }

  setMirrorAlwaysOnTop(sessionId: string, alwaysOnTop: boolean): void {
    const entry = this.mirrors.get(sessionId)
    if (!entry || entry.window.isDestroyed()) return
    entry.prevAlwaysOnTop = alwaysOnTop
    entry.window.setAlwaysOnTop(entry.ghostMode ? true : alwaysOnTop)
    this.configStore.updateDevicePref(entry.deviceKey, { alwaysOnTop })
  }

  /**
   * Ghost overlay mode: forces always-on-top, lowers window opacity, and enables OS click-through
   * (`setIgnoreMouseEvents(true, { forward: true })`) with a global shortcut (Cmd/Ctrl+Shift+G or Alt+Shift+G) to restore.
   */
  setMirrorGhostMode(sessionId: string, enabled: boolean, opacity?: number): { enabled: boolean; opacity: number } {
    const entry = this.mirrors.get(sessionId)
    if (!entry || entry.window.isDestroyed()) {
      return { enabled: false, opacity: 1 }
    }
    if (typeof opacity === 'number' && Number.isFinite(opacity)) {
      entry.ghostOpacity = Math.max(0.25, Math.min(1, opacity))
      this.configStore.updateDevicePref(entry.deviceKey, { ghostOpacity: entry.ghostOpacity })
    }
    entry.ghostMode = enabled
    if (enabled) {
      entry.window.setAlwaysOnTop(true, 'floating')
      entry.window.setOpacity(entry.ghostOpacity)
      entry.window.setIgnoreMouseEvents(true, { forward: true })
    } else {
      entry.window.setIgnoreMouseEvents(false)
      entry.window.setOpacity(1)
      entry.window.setAlwaysOnTop(entry.prevAlwaysOnTop)
    }
    this.syncGhostGlobalShortcut()
    if (!entry.window.isDestroyed()) {
      entry.window.webContents.send('mirror:ghost-changed', {
        enabled: entry.ghostMode,
        opacity: entry.ghostOpacity
      })
    }
    return { enabled: entry.ghostMode, opacity: entry.ghostOpacity }
  }

  setMirrorGhostOpacity(sessionId: string, opacity: number): number {
    const entry = this.mirrors.get(sessionId)
    if (!entry || entry.window.isDestroyed()) return 1
    const clamped = Math.max(0.25, Math.min(1, opacity))
    entry.ghostOpacity = clamped
    this.configStore.updateDevicePref(entry.deviceKey, { ghostOpacity: clamped })
    if (entry.ghostMode) {
      entry.window.setOpacity(clamped)
    }
    return clamped
  }

  cleanupGlobalShortcuts(): void {
    if (this.ghostHotkeyRegistered) {
      const accelerator = process.platform === 'darwin' ? 'CommandOrControl+Shift+G' : 'Alt+Shift+G'
      try {
        globalShortcut.unregister(accelerator)
      } catch {
        // ignore
      }
      this.ghostHotkeyRegistered = false
    }
  }

  closeMirrorWindow(sessionId: string): void {
    const entry = this.mirrors.get(sessionId)
    if (entry && !entry.window.isDestroyed()) {
      entry.window.close()
    }
  }

  broadcastToAllWindows(channel: string, payload: unknown): void {
    const dash = this.getDashboardWindow()
    if (dash) {
      dash.webContents.send(channel, payload)
    }
    for (const entry of this.mirrors.values()) {
      if (!entry.window.isDestroyed()) {
        entry.window.webContents.send(channel, payload)
      }
    }
  }

  updateDevicePrefAndNotify(deviceKey: string, patch: Partial<DevicePreference>): DevicePreference {
    const updated = this.configStore.updateDevicePref(deviceKey, patch)
    this.broadcastToAllWindows('config:updated', this.configStore.getConfig())
    return updated
  }
}
