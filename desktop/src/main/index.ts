import { app, clipboard, Menu, nativeTheme, session } from 'electron'
import path from 'node:path'
import type { ControlEvent, Device } from '../shared/types'
import { getPreset } from '../shared/presets'
import { buildAppDisplaySpec } from '../shared/app-display'
import { keepsApplicationMenu } from '../shared/window-chrome'
import { ClipboardBridge } from './clipboard-bridge'
import { ConfigStore } from './config-store'
import { CoreClient } from './core-client'
import { CoreManager } from './core-manager'
import { registerIPCHandlers } from './ipc-handlers'
import { DEV_CSP, isTrustedAppUrl, PRODUCTION_CSP, withSingleCSPHeader } from './security'
import { TrayManager } from './tray-manager'
import { WindowManager } from './window-manager'

const RENDERER_INDEX_PATH = path.resolve(__dirname, '../renderer/index.html')

function bootstrap(): void {
  const gotLock = app.requestSingleInstanceLock()
  if (!gotLock) {
    app.quit()
    return
  }

  let isQuitting = false
  let cleanupInFlight = false
  let cleanupDone = false
  let lastConnectedSerials = new Set<string>()
  let coreInitializedOnce = false
  const inFlightOpens = new Map<string, Promise<{ sessionId: string }>>()

  app.setName('PhoneMirror')

  // Strictly block navigation to arbitrary local files or external origins (R2DM-003).
  app.on('web-contents-created', (_event, contents) => {
    contents.setWindowOpenHandler(() => ({ action: 'deny' }))
    contents.on('will-navigate', (navEvent, navUrl) => {
      if (!isTrustedAppUrl(navUrl, RENDERER_INDEX_PATH, process.env['ELECTRON_RENDERER_URL'])) {
        navEvent.preventDefault()
      }
    })
  })

  app.whenReady().then(async () => {
    if (!keepsApplicationMenu(process.platform, app.isPackaged)) {
      Menu.setApplicationMenu(null)
    }

    // Inject deduplicated CSP headers on HTTP responses (dev Vite server & any HTTP requests);
    // production file:// HTML additionally embeds <meta http-equiv="Content-Security-Policy"> at build time (R2DM-002).
    const csp = process.env['ELECTRON_RENDERER_URL'] ? DEV_CSP : PRODUCTION_CSP
    session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
      callback({
        responseHeaders: withSingleCSPHeader(details.responseHeaders, csp)
      })
    })

    const configStore = new ConfigStore(app.getPath('userData'))
    const coreClient = new CoreClient()

    const clipboardBridge = new ClipboardBridge(
      {
        readText: () => clipboard.readText(),
        writeText: (text: string) => clipboard.writeText(text)
      },
      coreClient
    )

    const windowManager = new WindowManager(configStore, {
      isAppQuitting: () => isQuitting,
      onMirrorClosed: (sessionId) => {
        clipboardBridge.removeSession(sessionId)
        void coreClient.deleteSession(sessionId).catch(() => {})
      },
      onMirrorFocusChanged: (sessionId, focused) => {
        if (focused && clipboardBridge.isSessionSyncActive(sessionId)) {
          void clipboardBridge.pollOnce(sessionId)
        }
      }
    })

    const openMirrorForDevice = async (
      serial: string,
      hevcHardwareSupported = false,
      appOptions?: { packageName: string; appName: string; displaySpec?: string }
    ): Promise<{ sessionId: string }> => {
      const appPkg = appOptions?.packageName?.trim() || undefined
      const existingSessionId = windowManager.focusMirrorForSerial(serial, appPkg)
      if (existingSessionId) {
        return { sessionId: existingSessionId }
      }

      const openKey = appPkg ? `${serial}::app::${appPkg}` : serial
      const pending = inFlightOpens.get(openKey)
      if (pending) {
        return pending
      }

      const task = (async () => {
        const { connected } = await coreClient.getDevices()
        const device: Device = connected.find((d) => d.serial === serial) ?? {
          serial,
          deviceKey: serial,
          state: 'device',
          connectionType: 'usb',
          supported: true,
          audioSupported: true
        }

        const pref = configStore.getDevicePref(device.deviceKey)
        const general = configStore.getGeneral()
        const preset = getPreset(pref.preset, pref.customQuality)

        const useHevc =
          device.connectionType === 'wifi' && general.preferHevcOnWifi && hevcHardwareSupported
        // Wireless ADB TLS tunnels multiplex video + audio + touch over a single Wi-Fi TCP stream;
        // cap wireless bitrate gently on non-custom presets to prevent TCP congestion bursts while keeping sharpness.
        const effectiveBitRate =
          device.connectionType === 'wifi' && pref.preset !== 'custom'
            ? useHevc
              ? Math.min(preset.videoBitRate, 5_000_000)
              : Math.min(preset.videoBitRate, 6_000_000)
            : preset.videoBitRate

        const audioRoute = pref.audioRoute ?? (pref.audioEnabled ? 'pc' : 'device')
        const effectiveAudioEnabled = device.audioSupported && audioRoute !== 'device'

        const created = await coreClient.createSession({
          serial: device.serial,
          preset: pref.preset,
          maxSize: appPkg ? 0 : preset.maxSize,
          maxFps: preset.maxFps,
          videoBitRate: effectiveBitRate,
          videoCodec: useHevc ? 'h265' : 'h264',
          audioEnabled: effectiveAudioEnabled,
          audioRoute,
          screenOff: appPkg ? false : pref.screenOffOnMirror,
          stayAwake: pref.stayAwake,
          clipboardSync: pref.clipboardSync,
          inputMode: pref.inputMode,
          ...(appPkg
            ? {
                // The virtual display mirrors the phone's own screen (resolution + density) so apps look
                // exactly as on the device; a caller-provided spec still wins for explicit overrides.
                newDisplaySpec: appOptions?.displaySpec || buildAppDisplaySpec(device),
                startApp: `+${appPkg}`,
                appName: appOptions?.appName || appPkg
              }
            : {})
        })

        clipboardBridge.setSessionSyncActive(created.sessionId, pref.clipboardSync)
        const wsUrl = coreClient.getStreamWsUrl(created.wsPath)
        windowManager.openMirrorWindow(created.sessionId, created.device, created.session, wsUrl)
        return { sessionId: created.sessionId }
      })().finally(() => {
        inFlightOpens.delete(openKey)
      })

      inFlightOpens.set(openKey, task)
      return task
    }

    // Concurrently recover active mirrors after Go Core crash restart, checking rebindMirrorSession return value to prevent orphan leaks (R2DM-001).
    const recoverActiveMirrorsAfterRestart = async (): Promise<void> => {
      const activeMirrors = windowManager.listActiveMirrors()
      if (activeMirrors.length === 0) return

      await Promise.allSettled(
        activeMirrors.map(async (mirror) => {
          const pref = configStore.getDevicePref(mirror.deviceKey)
          const preset = getPreset(pref.preset, pref.customQuality)
          const wasClipSync = clipboardBridge.isSessionSyncActive(mirror.sessionId)
          const audioRoute = pref.audioRoute ?? (pref.audioEnabled ? 'pc' : 'device')
          try {
            const created = await coreClient.createSession({
              serial: mirror.serial,
              preset: pref.preset,
              maxSize: preset.maxSize,
              maxFps: preset.maxFps,
              videoBitRate: preset.videoBitRate,
              videoCodec: 'h264',
              audioEnabled: mirror.device.audioSupported && audioRoute !== 'device',
              audioRoute,
              screenOff: pref.screenOffOnMirror,
              stayAwake: pref.stayAwake,
              clipboardSync: wasClipSync,
              inputMode: pref.inputMode
            })
            const wsUrl = coreClient.getStreamWsUrl(created.wsPath)
            const rebound = windowManager.rebindMirrorSession(mirror.sessionId, created.session, wsUrl)
            if (!rebound) {
              // Window closed while Core restart recovery was in flight -> destroy newly created session immediately!
              await coreClient.deleteSession(created.sessionId).catch(() => {})
              clipboardBridge.removeSession(mirror.sessionId)
              return
            }
            clipboardBridge.removeSession(mirror.sessionId)
            clipboardBridge.setSessionSyncActive(created.sessionId, wasClipSync)
          } catch (err) {
            windowManager.broadcastToAllWindows('session:state-changed', {
              type: 'session_state_changed',
              sessionId: mirror.sessionId,
              serial: mirror.serial,
              state: 'ERROR',
              reason: (err as Error).message
            } satisfies ControlEvent)
          }
        })
      )
    }

    const isZhLocale = (): boolean => {
      const pref = configStore.getGeneral().language
      if (pref === 'zh-CN') return true
      if (pref === 'en-US') return false
      return app.getLocale().toLowerCase().startsWith('zh')
    }

    const trayManager = new TrayManager({
      isZh: isZhLocale,
      onShowDashboard: () => windowManager.createOrShowDashboard(),
      onMirrorDevice: (serial) => {
        void openMirrorForDevice(serial).catch(() => {
          windowManager.createOrShowDashboard()
        })
      },
      onQuit: () => {
        isQuitting = true
        app.quit()
      }
    })

    const coreManager = new CoreManager({
      getCustomAdbPath: () => configStore.getGeneral().customAdbPath,
      onReady: (info) => {
        coreClient.configure(info.addr, info.token)
        windowManager.broadcastToAllWindows('core:status', { ready: true, port: info.port })
        if (info.isRestart) {
          void recoverActiveMirrorsAfterRestart()
        }
      },
      onCrashed: (attempt, error) => {
        windowManager.broadcastToAllWindows('core:status', { ready: false, attempt, error })
      }
    })

    coreClient.onControlEvent((evt: ControlEvent) => {
      switch (evt.type) {
        case 'devices_updated': {
          const connected = evt.connected ?? []
          const discovered = evt.discovered ?? []
          trayManager.setDevices(connected)
          windowManager.broadcastToAllWindows('devices:updated', { connected, discovered })

          const readyOnline = connected.filter((d) => d.state === 'device')
          // Wait until initial metadata probe finishes (sdkInt > 0) before auto-opening so deviceKey (ro.serialno),
          // audioSupported (Android 11+), marketName, brand, and per-device preferences are all resolved accurately.
          const probedOnline = readyOnline.filter((d) => (d.sdkInt ?? 0) > 0)
          const newSerials = probedOnline.filter((d) => !lastConnectedSerials.has(d.serial))

          if (
            coreInitializedOnce &&
            configStore.getGeneral().autoOpenOnSingleDevice &&
            readyOnline.length === 1 &&
            probedOnline.length === 1 &&
            newSerials.length === 1 &&
            windowManager.canAutoOpenForSerial(newSerials[0].serial)
          ) {
            void openMirrorForDevice(newSerials[0].serial).catch(() => {})
          }

          lastConnectedSerials = new Set(probedOnline.map((d) => d.serial))
          coreInitializedOnce = true
          break
        }

        case 'device_clipboard_changed': {
          if (evt.text) {
            clipboardBridge.applyFromDevice(evt.text, evt.hash)
          }
          break
        }

        case 'transfer_progress': {
          if (evt.task) {
            windowManager.broadcastToAllWindows('transfer:progress', evt.task)
          }
          break
        }

        case 'session_state_changed': {
          windowManager.broadcastToAllWindows('session:state-changed', evt)
          break
        }

        case 'session_warning': {
          windowManager.broadcastToAllWindows('session:warning', evt)
          break
        }
      }
    })

    nativeTheme.on('updated', () => {
      windowManager.broadcastToAllWindows('theme:system-updated', {
        systemDark: nativeTheme.shouldUseDarkColors
      })
    })

    registerIPCHandlers({
      coreClient,
      configStore,
      windowManager,
      trayManager,
      clipboardBridge,
      openMirrorForDevice
    })

    trayManager.init()
    windowManager.createOrShowDashboard()

    try {
      await coreManager.start()
    } catch (err) {
      windowManager.broadcastToAllWindows('core:status', {
        ready: false,
        error: (err as Error).message
      })
    }

    app.on('second-instance', () => {
      windowManager.createOrShowDashboard()
    })

    app.on('activate', () => {
      windowManager.createOrShowDashboard()
    })

    app.on('window-all-closed', () => {
      if (!configStore.getGeneral().closeToTray && process.platform !== 'darwin') {
        isQuitting = true
        app.quit()
      }
    })

    app.on('before-quit', (event) => {
      isQuitting = true
      if (cleanupDone) return
      event.preventDefault()
      if (cleanupInFlight) return
      cleanupInFlight = true
      void (async () => {
        try {
          windowManager.cleanupGlobalShortcuts()
          clipboardBridge.dispose()
          trayManager.dispose()
          await coreManager.stop(() => coreClient.shutdown())
          coreClient.close()
        } finally {
          cleanupDone = true
          app.quit()
        }
      })()
    })
  })
}

bootstrap()
