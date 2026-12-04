import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type {
  AppConfig,
  ControlEvent,
  DaemonStatus,
  Device,
  DeviceEncoder,
  DevicePreference,
  GeneralConfig,
  InstalledApp,
  MdnsDevice,
  MediaItem,
  MirrorBootstrap,
  QRPairSession,
  RemoteFileEntry,
  ScreenshotResult,
  SessionPatch,
  SessionSummary,
  ToolKind,
  TransferTask,
  UpdateCheckResult
} from '../shared/types'

export interface PhoneMirrorAPI {
  getEnv(): Promise<{ platform: NodeJS.Platform; locale: string; systemDark: boolean; version: string }>
  checkUpdate(): Promise<UpdateCheckResult>
  openExternalUrl(url: string): Promise<void>
  getConfig(): Promise<AppConfig>
  updateGeneralConfig(patch: Partial<GeneralConfig>): Promise<GeneralConfig>
  updateDevicePref(deviceKey: string, patch: Partial<DevicePreference>): Promise<DevicePreference>
  getAdbStatus(): Promise<DaemonStatus>
  setAdbPath(customPath: string): Promise<DaemonStatus>
  listDevices(): Promise<{ connected: Device[]; discovered: MdnsDevice[] }>
  listDeviceApps(serial: string): Promise<InstalledApp[]>
  listDeviceEncoders(serial: string): Promise<DeviceEncoder[]>
  enableWireless(serial: string): Promise<{ ip: string; port: number; wirelessSerial: string }>
  connectWireless(address: string): Promise<{ serial: string }>
  disconnectWireless(address: string): Promise<{ disconnected: boolean }>
  pairWireless(pairAddress: string, code: string, connectAddress?: string): Promise<{ address: string }>
  startQRPair(): Promise<QRPairSession>
  getQRPairStatus(id: string): Promise<QRPairSession>
  cancelQRPair(id: string): Promise<void>
  openMirror(serial: string, hevcHardwareSupported?: boolean): Promise<{ sessionId: string }>
  openAppWindow(
    serial: string,
    packageName: string,
    appName: string,
    hevcHardwareSupported?: boolean,
    displaySpec?: string
  ): Promise<{ sessionId: string }>
  getMirrorBootstrap(sessionId: string): Promise<MirrorBootstrap | null>
  patchMirror(sessionId: string, deviceKey: string, patch: SessionPatch): Promise<SessionSummary>
  reconnectMirror(sessionId: string): Promise<SessionSummary>
  rebuildMirrorSession(sessionId: string): Promise<{ sessionId: string; wsUrl: string }>
  closeMirror(sessionId: string): Promise<void>
  minimizeMirror(sessionId: string): Promise<void>
  toggleMirrorZoom(sessionId: string): Promise<{ zoomed: boolean }>
  isMirrorZoomed(sessionId: string): Promise<{ zoomed: boolean }>
  openToolWindow(kind: ToolKind, serial: string): Promise<void>
  closeWindow(): Promise<void>
  notifyVideoResized(sessionId: string, width: number, height: number): Promise<void>
  setToolbarPinned(sessionId: string, pinned: boolean): Promise<void>
  setAlwaysOnTop(sessionId: string, alwaysOnTop: boolean): Promise<void>
  setGhostMode(sessionId: string, enabled: boolean, opacity?: number): Promise<{ enabled: boolean; opacity: number }>
  setGhostOpacity(sessionId: string, opacity: number): Promise<number>
  fallbackH264(sessionId: string, device: Device): Promise<{ sessionId: string; wsUrl: string }>
  preflightPaste(sessionId: string): Promise<{ ok: boolean }>
  pushFiles(serial: string, paths: string[], targetDir?: string): Promise<{ taskId: string; task: TransferTask }>
  listDeviceFiles(serial: string, remotePath: string): Promise<{ path: string; entries: RemoteFileEntry[] }>
  listDeviceMedia(serial: string): Promise<MediaItem[]>
  makeDeviceDir(serial: string, remotePath: string): Promise<void>
  deleteDeviceFiles(serial: string, remotePaths: string[]): Promise<void>
  pullFiles(
    serial: string,
    remotePaths: string[],
    localTargetDir?: string
  ): Promise<{ canceled: true } | { canceled: false; localDir: string; taskId: string; task: TransferTask }>
  installAPK(serial: string, apkPath: string): Promise<{ taskId: string; task: TransferTask }>
  cancelTransfer(taskId: string): Promise<void>
  captureScreenshot(serial: string, deviceLabel: string): Promise<ScreenshotResult>
  showInFolder(filePath: string): Promise<void>
  pickFile(title: string): Promise<string | null>
  pickFilesMulti(title: string): Promise<string[]>
  pickDirectory(title: string): Promise<string | null>
  getPathForFile(file: File): string

  onDevicesUpdated(cb: (data: { connected: Device[]; discovered: MdnsDevice[] }) => void): () => void
  onConfigUpdated(cb: (cfg: AppConfig) => void): () => void
  onTransferProgress(cb: (task: TransferTask) => void): () => void
  onSessionStateChanged(cb: (evt: ControlEvent) => void): () => void
  onSessionWarning(cb: (evt: ControlEvent) => void): () => void
  onMirrorFocusChanged(cb: (data: { focused: boolean }) => void): () => void
  onMirrorGhostChanged(cb: (data: { enabled: boolean; opacity: number }) => void): () => void
  onWindowZoomChanged(cb: (data: { zoomed: boolean }) => void): () => void
  onCoreStatus(cb: (data: { ready: boolean; port?: number; attempt?: number; error?: string }) => void): () => void
  onCoreRestarted(cb: (data: { sessionId: string; wsUrl: string }) => void): () => void
  onSystemThemeUpdated(cb: (data: { systemDark: boolean }) => void): () => void
}

function subscribe<T>(channel: string, cb: (payload: T) => void): () => void {
  const listener = (_event: Electron.IpcRendererEvent, payload: T): void => cb(payload)
  ipcRenderer.on(channel, listener)
  return () => {
    ipcRenderer.removeListener(channel, listener)
  }
}

const api: PhoneMirrorAPI = {
  getEnv: () => ipcRenderer.invoke('app:get-env'),
  checkUpdate: () => ipcRenderer.invoke('app:check-update'),
  openExternalUrl: (url) => ipcRenderer.invoke('shell:open-external', url),
  getConfig: () => ipcRenderer.invoke('config:get'),
  updateGeneralConfig: (patch) => ipcRenderer.invoke('config:update-general', patch),
  updateDevicePref: (deviceKey, patch) => ipcRenderer.invoke('config:update-device', deviceKey, patch),
  getAdbStatus: () => ipcRenderer.invoke('adb:status'),
  setAdbPath: (customPath) => ipcRenderer.invoke('adb:set-path', customPath),
  listDevices: () => ipcRenderer.invoke('devices:list'),
  listDeviceApps: (serial) => ipcRenderer.invoke('devices:list-apps', serial),
  listDeviceEncoders: (serial) => ipcRenderer.invoke('devices:list-encoders', serial),
  enableWireless: (serial) => ipcRenderer.invoke('wireless:enable', serial),
  connectWireless: (address) => ipcRenderer.invoke('wireless:connect', address),
  disconnectWireless: (address) => ipcRenderer.invoke('wireless:disconnect', address),
  pairWireless: (pairAddress, code, connectAddress) =>
    ipcRenderer.invoke('wireless:pair', pairAddress, code, connectAddress),
  startQRPair: () => ipcRenderer.invoke('wireless:qr-start'),
  getQRPairStatus: (id) => ipcRenderer.invoke('wireless:qr-status', id),
  cancelQRPair: (id) => ipcRenderer.invoke('wireless:qr-cancel', id),
  openMirror: (serial, hevcHardwareSupported) =>
    ipcRenderer.invoke('mirror:open', serial, hevcHardwareSupported),
  openAppWindow: (serial, packageName, appName, hevcHardwareSupported, displaySpec) =>
    ipcRenderer.invoke('mirror:open-app', serial, packageName, appName, hevcHardwareSupported, displaySpec),
  getMirrorBootstrap: (sessionId) => ipcRenderer.invoke('mirror:get-bootstrap', sessionId),
  patchMirror: (sessionId, deviceKey, patch) => ipcRenderer.invoke('mirror:patch', sessionId, deviceKey, patch),
  reconnectMirror: (sessionId) => ipcRenderer.invoke('mirror:reconnect', sessionId),
  rebuildMirrorSession: (sessionId) => ipcRenderer.invoke('mirror:rebuild-session', sessionId),
  closeMirror: (sessionId) => ipcRenderer.invoke('mirror:close', sessionId),
  minimizeMirror: (sessionId) => ipcRenderer.invoke('mirror:minimize', sessionId),
  toggleMirrorZoom: (sessionId) => ipcRenderer.invoke('mirror:toggle-zoom', sessionId),
  isMirrorZoomed: (sessionId) => ipcRenderer.invoke('mirror:is-zoomed', sessionId),
  openToolWindow: (kind, serial) => ipcRenderer.invoke('tool:open', kind, serial),
  closeWindow: () => ipcRenderer.invoke('window:close'),
  notifyVideoResized: (sessionId, width, height) =>
    ipcRenderer.invoke('mirror:video-resized', sessionId, width, height),
  setToolbarPinned: (sessionId, pinned) => ipcRenderer.invoke('mirror:set-toolbar-pinned', sessionId, pinned),
  setAlwaysOnTop: (sessionId, alwaysOnTop) =>
    ipcRenderer.invoke('mirror:set-always-on-top', sessionId, alwaysOnTop),
  setGhostMode: (sessionId, enabled, opacity) =>
    ipcRenderer.invoke('mirror:set-ghost-mode', sessionId, enabled, opacity),
  setGhostOpacity: (sessionId, opacity) => ipcRenderer.invoke('mirror:set-ghost-opacity', sessionId, opacity),
  fallbackH264: (sessionId, device) => ipcRenderer.invoke('mirror:fallback-h264', sessionId, device),
  preflightPaste: (sessionId) => ipcRenderer.invoke('clipboard:preflight-paste', sessionId),
  pushFiles: (serial, paths, targetDir) => ipcRenderer.invoke('transfer:push-files', serial, paths, targetDir),
  listDeviceFiles: (serial, remotePath) => ipcRenderer.invoke('files:list', serial, remotePath),
  listDeviceMedia: (serial) => ipcRenderer.invoke('media:list', serial),
  makeDeviceDir: (serial, remotePath) => ipcRenderer.invoke('files:mkdir', serial, remotePath),
  deleteDeviceFiles: (serial, remotePaths) => ipcRenderer.invoke('files:delete', serial, remotePaths),
  pullFiles: (serial, remotePaths, localTargetDir) =>
    ipcRenderer.invoke('transfer:pull-files', serial, remotePaths, localTargetDir),
  installAPK: (serial, apkPath) => ipcRenderer.invoke('transfer:install-apk', serial, apkPath),
  cancelTransfer: (taskId) => ipcRenderer.invoke('transfer:cancel', taskId),
  captureScreenshot: (serial, deviceLabel) => ipcRenderer.invoke('device:screenshot', serial, deviceLabel),
  showInFolder: (filePath) => ipcRenderer.invoke('shell:show-in-folder', filePath),
  pickFile: (title) => ipcRenderer.invoke('dialog:pick-file', title),
  pickFilesMulti: (title) => ipcRenderer.invoke('dialog:pick-files-multi', title),
  pickDirectory: (title) => ipcRenderer.invoke('dialog:pick-directory', title),
  getPathForFile: (file) => webUtils.getPathForFile(file),

  onDevicesUpdated: (cb) => subscribe('devices:updated', cb),
  onConfigUpdated: (cb) => subscribe('config:updated', cb),
  onTransferProgress: (cb) => subscribe('transfer:progress', cb),
  onSessionStateChanged: (cb) => subscribe('session:state-changed', cb),
  onSessionWarning: (cb) => subscribe('session:warning', cb),
  onMirrorFocusChanged: (cb) => subscribe('mirror:focus-changed', cb),
  onMirrorGhostChanged: (cb) => subscribe('mirror:ghost-changed', cb),
  onWindowZoomChanged: (cb) => subscribe('window:zoom-changed', cb),
  onCoreStatus: (cb) => subscribe('core:status', cb),
  onCoreRestarted: (cb) => subscribe('mirror:core-restarted', cb),
  onSystemThemeUpdated: (cb) => subscribe('theme:system-updated', cb)
}

contextBridge.exposeInMainWorld('phoneMirror', api)

declare global {
  interface Window {
    phoneMirror: PhoneMirrorAPI
  }
}
