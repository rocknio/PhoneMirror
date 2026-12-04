import { app, BrowserWindow, dialog, ipcMain, nativeTheme, shell, type IpcMainInvokeEvent } from 'electron'
import fs from 'node:fs'
import path from 'node:path'
import type {
  Device,
  DevicePreference,
  GeneralConfig,
  SessionPatch,
  ToolKind
} from '../shared/types'
import { getPreset } from '../shared/presets'
import { buildAppDisplaySpec } from '../shared/app-display'
import type { ClipboardBridge } from './clipboard-bridge'
import type { ConfigStore } from './config-store'
import { CoreAPIError, type CoreClient } from './core-client'
import { handleScreenshotOutput, resolveScreenshotDir } from './screenshot'
import { isTrustedAppUrl } from './security'
import type { TrayManager } from './tray-manager'
import { checkForGitHubUpdate } from './updater'
import type { WindowManager } from './window-manager'

export interface IPCHandlerDeps {
  coreClient: CoreClient
  configStore: ConfigStore
  windowManager: WindowManager
  trayManager: TrayManager
  clipboardBridge: ClipboardBridge
  openMirrorForDevice: (
    serial: string,
    preferHevcSupported?: boolean,
    appOptions?: { packageName: string; appName: string; displaySpec?: string }
  ) => Promise<{ sessionId: string }>
}

const RENDERER_INDEX_PATH = path.resolve(__dirname, '../renderer/index.html')

function isTrustedSender(event: IpcMainInvokeEvent): boolean {
  // Reject IPC from sub-frames/iframes as well as untrusted origins/files (R2DM-003).
  if (!event.senderFrame || event.senderFrame !== event.sender.mainFrame) {
    return false
  }
  return isTrustedAppUrl(event.senderFrame.url, RENDERER_INDEX_PATH, process.env['ELECTRON_RENDERER_URL'])
}

function assertNonEmptyString(val: unknown, name: string): string {
  if (typeof val !== 'string' || val.trim() === '') {
    throw new Error(`Invalid IPC argument: ${name} must be a non-empty string`)
  }
  return val
}

function assertString(val: unknown, name: string): string {
  if (typeof val !== 'string') {
    throw new Error(`Invalid IPC argument: ${name} must be a string`)
  }
  return val
}

function assertPlainObject(val: unknown, name: string): Record<string, unknown> {
  if (!val || typeof val !== 'object' || Array.isArray(val)) {
    throw new Error(`Invalid IPC argument: ${name} must be an object`)
  }
  return val as Record<string, unknown>
}

function assertPositiveInt(val: unknown, name: string): number {
  if (typeof val !== 'number' || !Number.isFinite(val) || val <= 0) {
    throw new Error(`Invalid IPC argument: ${name} must be a positive number`)
  }
  return Math.round(val)
}

function assertBoolean(val: unknown, name: string): boolean {
  if (typeof val !== 'boolean') {
    throw new Error(`Invalid IPC argument: ${name} must be a boolean`)
  }
  return val
}

function assertStringArray(val: unknown, name: string): string[] {
  if (!Array.isArray(val) || val.length === 0 || !val.every((x) => typeof x === 'string' && x.trim() !== '')) {
    throw new Error(`Invalid IPC argument: ${name} must be a non-empty string array`)
  }
  return val
}

const TOOL_KINDS: readonly ToolKind[] = ['files', 'apps', 'media']

function assertToolKind(val: unknown): ToolKind {
  if (typeof val !== 'string' || !(TOOL_KINDS as readonly string[]).includes(val)) {
    throw new Error('Invalid IPC argument: kind must be one of files, apps, media')
  }
  return val as ToolKind
}

export function registerIPCHandlers(deps: IPCHandlerDeps): void {
  const { coreClient, configStore, windowManager, trayManager, clipboardBridge, openMirrorForDevice } = deps
  const allowedScreenshotFiles = new Set<string>()
  const allowedPulledDirs = new Set<string>()
  const inFlightRebuilds = new Map<string, Promise<{ sessionId: string; wsUrl: string }>>()

  const handle = <Args extends unknown[], Res>(
    channel: string,
    fn: (event: IpcMainInvokeEvent, ...args: Args) => Promise<Res> | Res
  ): void => {
    ipcMain.handle(channel, (event, ...args) => {
      if (!isTrustedSender(event)) {
        throw new Error(`Rejected IPC call on ${channel} from untrusted origin`)
      }
      return fn(event, ...(args as Args))
    })
  }

  /**
   * Recreates a session on Go Core (forced to H.264) and safely rebinds the live MirrorWindow.
   * If the window closed while createSession was in flight, immediately deletes the orphan session
   * and skips ClipboardBridge registration (R2DM-001).
   */
  const rebuildMirrorSession = async (
    oldSessionId: string,
    overrideDevice?: Device
  ): Promise<{ sessionId: string; wsUrl: string }> => {
    const existingFlight = inFlightRebuilds.get(oldSessionId)
    if (existingFlight) {
      return existingFlight
    }

    const boot = windowManager.getMirrorBootstrap(oldSessionId)
    if (!boot) {
      throw new Error(`Mirror window for session ${oldSessionId} is no longer open`)
    }

    const device = overrideDevice ?? boot.device
    const serial = device.serial
    const deviceKey = device.deviceKey

    const task = (async () => {
      const pref = configStore.getDevicePref(deviceKey)
      const preset = getPreset(pref.preset, pref.customQuality)
      const wasClipSync = clipboardBridge.isSessionSyncActive(oldSessionId) || pref.clipboardSync
      const audioRoute = pref.audioRoute ?? (pref.audioEnabled ? 'pc' : 'device')

      await coreClient.deleteSession(oldSessionId).catch(() => {})

      const created = await coreClient.createSession({
        serial,
        preset: pref.preset,
        maxSize: boot.session.appPackage ? 0 : preset.maxSize,
        maxFps: preset.maxFps,
        videoBitRate: preset.videoBitRate,
        videoCodec: 'h264',
        audioEnabled: Boolean(device.audioSupported) && audioRoute !== 'device',
        audioRoute,
        screenOff: boot.session.appPackage ? false : pref.screenOffOnMirror,
        stayAwake: pref.stayAwake,
        clipboardSync: wasClipSync,
        inputMode: pref.inputMode,
          ...(boot.session.appPackage
            ? {
                newDisplaySpec: buildAppDisplaySpec(device),
                startApp: `+${boot.session.appPackage}`,
              appName: boot.session.appName || boot.session.appPackage
            }
          : {})
      })

      const wsUrl = coreClient.getStreamWsUrl(created.wsPath)
      const rebound = windowManager.rebindMirrorSession(oldSessionId, created.session, wsUrl)
      if (!rebound) {
        // Window closed while createSession was running -> tear down newly created Go Core session immediately (R2DM-001).
        await coreClient.deleteSession(created.sessionId).catch(() => {})
        clipboardBridge.removeSession(oldSessionId)
        throw new Error('Mirror window closed before session could be rebound')
      }

      clipboardBridge.removeSession(oldSessionId)
      clipboardBridge.setSessionSyncActive(created.sessionId, wasClipSync)
      return { sessionId: created.sessionId, wsUrl }
    })().finally(() => {
      inFlightRebuilds.delete(oldSessionId)
    })

    inFlightRebuilds.set(oldSessionId, task)
    return task
  }

  handle('app:get-env', () => ({
    platform: process.platform,
    locale: app.getLocale(),
    systemDark: nativeTheme.shouldUseDarkColors,
    version: app.getVersion()
  }))

  handle('app:check-update', () => checkForGitHubUpdate(app.getVersion()))

  handle('shell:open-external', (_event, rawUrl: string) => {
    const urlStr = assertNonEmptyString(rawUrl, 'url')
    let parsed: URL
    try {
      parsed = new URL(urlStr)
    } catch {
      throw new Error('Invalid external URL')
    }
    if (parsed.protocol !== 'https:' || parsed.hostname !== 'github.com') {
      throw new Error('Rejected external URL outside https://github.com')
    }
    return shell.openExternal(parsed.toString())
  })

  handle('config:get', () => configStore.getConfig())

  handle('config:update-general', async (_event, rawPatch: Partial<GeneralConfig>) => {
    assertPlainObject(rawPatch, 'patch')
    const prev = configStore.getGeneral()
    const updated = configStore.updateGeneral(rawPatch)
    if (rawPatch.customAdbPath !== undefined && rawPatch.customAdbPath !== prev.customAdbPath) {
      try {
        await coreClient.setAdbConfig(updated.customAdbPath)
      } catch {
        // surfaced via adb status
      }
    }
    trayManager.rebuildMenu()
    windowManager.broadcastToAllWindows('config:updated', configStore.getConfig())
    return updated
  })

  handle('config:update-device', (_event, rawKey: string, rawPatch: Partial<DevicePreference>) => {
    const deviceKey = assertNonEmptyString(rawKey, 'deviceKey')
    assertPlainObject(rawPatch, 'patch')
    return windowManager.updateDevicePrefAndNotify(deviceKey, rawPatch)
  })

  handle('adb:status', () => coreClient.getAdbStatus())

  handle('adb:set-path', async (_event, rawPath: string) => {
    const customPath = assertString(rawPath, 'customPath')
    configStore.updateGeneral({ customAdbPath: customPath })
    const st = await coreClient.setAdbConfig(customPath)
    windowManager.broadcastToAllWindows('config:updated', configStore.getConfig())
    return st
  })

  handle('devices:list', () => coreClient.getDevices())

  handle('wireless:enable', (_event, rawSerial: string) =>
    coreClient.enableWireless(assertNonEmptyString(rawSerial, 'serial'))
  )
  handle('wireless:connect', (_event, rawAddr: string) =>
    coreClient.connectWireless(assertNonEmptyString(rawAddr, 'address'))
  )
  handle('wireless:disconnect', (_event, rawAddr: string) =>
    coreClient.disconnectWireless(assertNonEmptyString(rawAddr, 'address'))
  )
  handle(
    'wireless:pair',
    (_event, rawPairAddr: string, rawCode: string, rawConnAddr?: string) =>
      coreClient.pairWireless(
        assertNonEmptyString(rawPairAddr, 'pairAddress'),
        assertNonEmptyString(rawCode, 'code'),
        rawConnAddr !== undefined ? assertString(rawConnAddr, 'connectAddress') : undefined
      )
  )

  handle('wireless:qr-start', () => coreClient.startQRPair())
  handle('wireless:qr-status', (_event, rawId: string) =>
    coreClient.getQRPairStatus(assertNonEmptyString(rawId, 'id'))
  )
  handle('wireless:qr-cancel', (_event, rawId: string) =>
    coreClient.cancelQRPair(assertNonEmptyString(rawId, 'id'))
  )

  handle('mirror:open', (_event, rawSerial: string, hevcHardwareSupported?: boolean) =>
    openMirrorForDevice(assertNonEmptyString(rawSerial, 'serial'), Boolean(hevcHardwareSupported))
  )

  handle(
    'mirror:open-app',
    (
      _event,
      rawSerial: string,
      rawPkg: string,
      rawAppName: string,
      hevcHardwareSupported?: boolean,
      rawDisplaySpec?: string
    ) =>
      openMirrorForDevice(assertNonEmptyString(rawSerial, 'serial'), Boolean(hevcHardwareSupported), {
        packageName: assertNonEmptyString(rawPkg, 'packageName'),
        appName: assertString(rawAppName, 'appName'),
        displaySpec: typeof rawDisplaySpec === 'string' && rawDisplaySpec.trim() ? rawDisplaySpec.trim() : undefined
      })
  )

  handle('devices:list-apps', (_event, rawSerial: string) =>
    coreClient.listDeviceApps(assertNonEmptyString(rawSerial, 'serial'))
  )

  handle('devices:list-encoders', (_event, rawSerial: string) =>
    coreClient.listDeviceEncoders(assertNonEmptyString(rawSerial, 'serial'))
  )

  handle('mirror:get-bootstrap', (_event, rawSessionId: string) =>
    windowManager.getMirrorBootstrap(assertNonEmptyString(rawSessionId, 'sessionId'))
  )

  handle('mirror:patch', async (_event, rawSessionId: string, rawDeviceKey: string, rawPatch: SessionPatch) => {
    const sessionId = assertNonEmptyString(rawSessionId, 'sessionId')
    const deviceKey = assertNonEmptyString(rawDeviceKey, 'deviceKey')
    assertPlainObject(rawPatch, 'patch')

    const summary = await coreClient.patchSession(sessionId, rawPatch)

    const prefPatch: Partial<DevicePreference> = {}
    if (rawPatch.clipboardSync !== undefined) {
      clipboardBridge.setSessionSyncActive(sessionId, rawPatch.clipboardSync)
      prefPatch.clipboardSync = rawPatch.clipboardSync
    }
    if (rawPatch.inputMode !== undefined) {
      prefPatch.inputMode = rawPatch.inputMode
    }
    if (rawPatch.screenOff !== undefined) {
      prefPatch.screenOffOnMirror = rawPatch.screenOff
    }
    if (rawPatch.stayAwake !== undefined) {
      prefPatch.stayAwake = rawPatch.stayAwake
    }
    if (Object.keys(prefPatch).length > 0) {
      configStore.updateDevicePref(deviceKey, prefPatch)
      windowManager.broadcastToAllWindows('config:updated', configStore.getConfig())
    }
    return summary
  })

  handle('mirror:reconnect', async (_event, rawSessionId: string) => {
    const sessionId = assertNonEmptyString(rawSessionId, 'sessionId')
    try {
      return await coreClient.reconnectSession(sessionId)
    } catch (err) {
      // If session no longer exists in Go Core (e.g. after Core restart or failed H.265 fallback),
      // recreate & rebind cleanly instead of leaving the Reconnect button permanently stuck on 404 (R2DM-001 / R2DR-002).
      const isNotFound =
        err instanceof CoreAPIError && (err.status === 404 || err.code === 'ERR_NOT_FOUND')
      if (!isNotFound || !windowManager.getMirrorBootstrap(sessionId)) {
        throw err
      }
      const rebuilt = await rebuildMirrorSession(sessionId)
      const boot = windowManager.getMirrorBootstrap(rebuilt.sessionId)
      if (boot) return boot.session
      throw err
    }
  })

  handle('mirror:close', (_event, rawSessionId: string) => {
    windowManager.closeMirrorWindow(assertNonEmptyString(rawSessionId, 'sessionId'))
  })

  handle('mirror:minimize', (_event, rawSessionId: string) => {
    windowManager.minimizeMirrorWindow(assertNonEmptyString(rawSessionId, 'sessionId'))
  })

  handle('mirror:toggle-zoom', (_event, rawSessionId: string) => ({
    zoomed: windowManager.toggleMirrorZoom(assertNonEmptyString(rawSessionId, 'sessionId'))
  }))

  handle('mirror:is-zoomed', (_event, rawSessionId: string) => ({
    zoomed: windowManager.isMirrorZoomed(assertNonEmptyString(rawSessionId, 'sessionId'))
  }))

  handle('tool:open', (_event, rawKind: string, rawSerial: string) => {
    windowManager.openToolWindow(
      assertToolKind(rawKind),
      assertNonEmptyString(rawSerial, 'serial')
    )
  })

  // Tool windows close themselves through this (e.g. the app launcher after launching an app).
  handle('window:close', (event) => {
    BrowserWindow.fromWebContents(event.sender)?.close()
  })

  handle('mirror:video-resized', (_event, rawSessionId: string, rawW: number, rawH: number) => {
    windowManager.updateMirrorVideoDimensions(
      assertNonEmptyString(rawSessionId, 'sessionId'),
      assertPositiveInt(rawW, 'width'),
      assertPositiveInt(rawH, 'height')
    )
  })

  handle('mirror:set-toolbar-pinned', (_event, rawSessionId: string, rawPinned: boolean) => {
    windowManager.setMirrorToolbarPinned(
      assertNonEmptyString(rawSessionId, 'sessionId'),
      assertBoolean(rawPinned, 'pinned')
    )
  })

  handle('mirror:set-always-on-top', (_event, rawSessionId: string, rawTop: boolean) => {
    windowManager.setMirrorAlwaysOnTop(
      assertNonEmptyString(rawSessionId, 'sessionId'),
      assertBoolean(rawTop, 'alwaysOnTop')
    )
  })

  handle('mirror:set-ghost-mode', (_event, rawSessionId: string, rawEnabled: boolean, rawOpacity?: number) => {
    const sid = assertNonEmptyString(rawSessionId, 'sessionId')
    const enabled = assertBoolean(rawEnabled, 'enabled')
    const op = typeof rawOpacity === 'number' && Number.isFinite(rawOpacity) ? rawOpacity : undefined
    return windowManager.setMirrorGhostMode(sid, enabled, op)
  })

  handle('mirror:set-ghost-opacity', (_event, rawSessionId: string, rawOpacity: number) => {
    const sid = assertNonEmptyString(rawSessionId, 'sessionId')
    if (typeof rawOpacity !== 'number' || !Number.isFinite(rawOpacity)) {
      throw new Error('Invalid IPC argument: opacity must be a finite number')
    }
    return windowManager.setMirrorGhostOpacity(sid, rawOpacity)
  })

  handle('mirror:rebuild-session', async (_event, rawSessionId: string) => {
    const oldSessionId = assertNonEmptyString(rawSessionId, 'sessionId')
    return rebuildMirrorSession(oldSessionId)
  })

  handle('mirror:fallback-h264', async (_event, rawSessionId: string, rawDevice: Device) => {
    const oldSessionId = assertNonEmptyString(rawSessionId, 'sessionId')
    assertPlainObject(rawDevice, 'device')
    assertNonEmptyString(rawDevice.serial, 'device.serial')
    assertNonEmptyString(rawDevice.deviceKey, 'device.deviceKey')
    return rebuildMirrorSession(oldSessionId, rawDevice)
  })

  handle('clipboard:preflight-paste', async (_event, rawSessionId: string) => {
    await clipboardBridge.flushBeforePaste(assertNonEmptyString(rawSessionId, 'sessionId'))
    return { ok: true }
  })

  handle('transfer:push-files', (_event, rawSerial: string, rawPaths: string[], rawTargetDir?: string) => {
    const serial = assertNonEmptyString(rawSerial, 'serial')
    const paths = assertStringArray(rawPaths, 'paths')
    const targetDir =
      typeof rawTargetDir === 'string' && rawTargetDir.trim() !== ''
        ? rawTargetDir.trim()
        : configStore.getGeneral().filePushTargetDir
    return coreClient.pushFiles(serial, paths, targetDir)
  })

  handle('files:list', (_event, rawSerial: string, rawRemotePath: string) => {
    const serial = assertNonEmptyString(rawSerial, 'serial')
    const remotePath = assertNonEmptyString(rawRemotePath, 'remotePath')
    return coreClient.listDeviceFiles(serial, remotePath)
  })

  handle('files:mkdir', (_event, rawSerial: string, rawRemotePath: string) => {
    const serial = assertNonEmptyString(rawSerial, 'serial')
    const remotePath = assertNonEmptyString(rawRemotePath, 'remotePath')
    return coreClient.makeDeviceDir(serial, remotePath)
  })

  handle('files:delete', (_event, rawSerial: string, rawRemotePaths: string[]) => {
    const serial = assertNonEmptyString(rawSerial, 'serial')
    const remotePaths = assertStringArray(rawRemotePaths, 'remotePaths')
    return coreClient.deleteDeviceFiles(serial, remotePaths)
  })

  handle('media:list', (_event, rawSerial: string) => {
    return coreClient.listDeviceMedia(assertNonEmptyString(rawSerial, 'serial'))
  })

  handle('transfer:pull-files', async (_event, rawSerial: string, rawRemotePaths: string[], rawLocalDir?: string) => {
    const serial = assertNonEmptyString(rawSerial, 'serial')
    const remotePaths = assertStringArray(rawRemotePaths, 'remotePaths')
    let localDir = typeof rawLocalDir === 'string' && rawLocalDir.trim() !== '' ? rawLocalDir.trim() : ''
    if (!localDir) {
      const picked = await dialog.showOpenDialog({
        title: 'Select destination folder',
        defaultPath: app.getPath('downloads'),
        properties: ['openDirectory', 'createDirectory']
      })
      if (picked.canceled || !picked.filePaths[0]) {
        return { canceled: true as const }
      }
      localDir = picked.filePaths[0]
    }
    allowedPulledDirs.add(path.resolve(localDir))
    const res = await coreClient.pullFiles(serial, remotePaths, localDir)
    return { canceled: false as const, localDir, ...res }
  })

  handle('dialog:pick-files-multi', async (_event, rawTitle: string) => {
    const res = await dialog.showOpenDialog({
      title: assertString(rawTitle, 'title'),
      properties: ['openFile', 'multiSelections']
    })
    return res.canceled ? [] : res.filePaths
  })

  handle('transfer:install-apk', (_event, rawSerial: string, rawApkPath: string) => {
    const serial = assertNonEmptyString(rawSerial, 'serial')
    const apkPath = assertNonEmptyString(rawApkPath, 'apkPath')
    return coreClient.installAPK(serial, apkPath)
  })

  handle('transfer:cancel', (_event, rawTaskId: string) => {
    return coreClient.cancelTransfer(assertNonEmptyString(rawTaskId, 'taskId'))
  })

  handle('device:screenshot', async (_event, rawSerial: string, rawLabel: string) => {
    const serial = assertNonEmptyString(rawSerial, 'serial')
    const deviceLabel = assertString(rawLabel, 'deviceLabel')
    const png = await coreClient.captureScreenshot(serial)
    const general = configStore.getGeneral()
    const result = handleScreenshotOutput(png, deviceLabel, general.screenshotMode, general.screenshotDir)
    if (result.savedPath) {
      allowedScreenshotFiles.add(path.resolve(result.savedPath))
    }
    return result
  })

  handle('shell:show-in-folder', (_event, rawFilePath: string) => {
    const resolved = path.resolve(assertNonEmptyString(rawFilePath, 'filePath'))
    const shotDir = path.resolve(resolveScreenshotDir(configStore.getGeneral().screenshotDir))
    const inShotDir = resolved === shotDir || resolved.startsWith(shotDir + path.sep)
    let inPulledDir = false
    for (const d of allowedPulledDirs) {
      if (resolved === d || resolved.startsWith(d + path.sep)) {
        inPulledDir = true
        break
      }
    }
    if (!allowedScreenshotFiles.has(resolved) && !inShotDir && !inPulledDir) {
      throw new Error('Rejected shell:show-in-folder path outside allowed output directories')
    }
    if (!fs.existsSync(resolved)) {
      throw new Error('Target file or directory does not exist')
    }
    shell.showItemInFolder(resolved)
  })

  handle('dialog:pick-file', async (_event, rawTitle: string) => {
    const res = await dialog.showOpenDialog({
      title: assertString(rawTitle, 'title'),
      properties: ['openFile']
    })
    return res.canceled ? null : res.filePaths[0] ?? null
  })

  handle('dialog:pick-directory', async (_event, rawTitle: string) => {
    const res = await dialog.showOpenDialog({
      title: assertString(rawTitle, 'title'),
      properties: ['openDirectory', 'createDirectory']
    })
    return res.canceled ? null : res.filePaths[0] ?? null
  })
}
