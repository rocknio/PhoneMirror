import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type {
  AppConfig,
  ControlEvent,
  DaemonStatus,
  Device,
  DevicePreference,
  GeneralConfig,
  MdnsDevice,
  MirrorBootstrap,
  RemoteFileEntry,
  ScreenshotResult,
  SessionPatch,
  SessionSummary,
  TransferTask
} from '../shared/types'

export interface PhoneMirrorAPI {
  getEnv(): Promise<{ platform: NodeJS.Platform; locale: string; systemDark: boolean; version: string }>
  getConfig(): Promise<AppConfig>
  updateGeneralConfig(patch: Partial<GeneralConfig>): Promise<GeneralConfig>
  updateDevicePref(deviceKey: string, patch: Partial<DevicePreference>): Promise<DevicePreference>
  getAdbStatus(): Promise<DaemonStatus>
  setAdbPath(customPath: string): Promise<DaemonStatus>
  listDevices(): Promise<{ connected: Device[]; discovered: MdnsDevice[] }>
  enableWireless(serial: string): Promise<{ ip: string; port: number; wirelessSerial: string }>
  connectWireless(address: string): Promise<{ serial: string }>
  disconnectWireless(address: string): Promise<{ disconnected: boolean }>
  pairWireless(pairAddress: string, code: string, connectAddress?: string): Promise<{ address: string }>
  openMirror(serial: string, hevcHardwareSupported?: boolean): Promise<{ sessionId: string }>
  getMirrorBootstrap(sessionId: string): Promise<MirrorBootstrap | null>
  patchMirror(sessionId: string, deviceKey: string, patch: SessionPatch): Promise<SessionSummary>
  reconnectMirror(sessionId: string): Promise<SessionSummary>
  closeMirror(sessionId: string): Promise<void>
  notifyVideoResized(sessionId: string, width: number, height: number): Promise<void>
  setToolbarPinned(sessionId: string, pinned: boolean): Promise<void>
  setAlwaysOnTop(sessionId: string, alwaysOnTop: boolean): Promise<void>
  fallbackH264(sessionId: string, device: Device): Promise<{ sessionId: string; wsUrl: string }>
  preflightPaste(sessionId: string): Promise<{ ok: boolean }>
  pushFiles(serial: string, paths: string[], targetDir?: string): Promise<{ taskId: string; task: TransferTask }>
  listDeviceFiles(serial: string, remotePath: string): Promise<{ path: string; entries: RemoteFileEntry[] }>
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
  getConfig: () => ipcRenderer.invoke('config:get'),
  updateGeneralConfig: (patch) => ipcRenderer.invoke('config:update-general', patch),
  updateDevicePref: (deviceKey, patch) => ipcRenderer.invoke('config:update-device', deviceKey, patch),
  getAdbStatus: () => ipcRenderer.invoke('adb:status'),
  setAdbPath: (customPath) => ipcRenderer.invoke('adb:set-path', customPath),
  listDevices: () => ipcRenderer.invoke('devices:list'),
  enableWireless: (serial) => ipcRenderer.invoke('wireless:enable', serial),
  connectWireless: (address) => ipcRenderer.invoke('wireless:connect', address),
  disconnectWireless: (address) => ipcRenderer.invoke('wireless:disconnect', address),
  pairWireless: (pairAddress, code, connectAddress) =>
    ipcRenderer.invoke('wireless:pair', pairAddress, code, connectAddress),
  openMirror: (serial, hevcHardwareSupported) =>
    ipcRenderer.invoke('mirror:open', serial, hevcHardwareSupported),
  getMirrorBootstrap: (sessionId) => ipcRenderer.invoke('mirror:get-bootstrap', sessionId),
  patchMirror: (sessionId, deviceKey, patch) => ipcRenderer.invoke('mirror:patch', sessionId, deviceKey, patch),
  reconnectMirror: (sessionId) => ipcRenderer.invoke('mirror:reconnect', sessionId),
  closeMirror: (sessionId) => ipcRenderer.invoke('mirror:close', sessionId),
  notifyVideoResized: (sessionId, width, height) =>
    ipcRenderer.invoke('mirror:video-resized', sessionId, width, height),
  setToolbarPinned: (sessionId, pinned) => ipcRenderer.invoke('mirror:set-toolbar-pinned', sessionId, pinned),
  setAlwaysOnTop: (sessionId, alwaysOnTop) =>
    ipcRenderer.invoke('mirror:set-always-on-top', sessionId, alwaysOnTop),
  fallbackH264: (sessionId, device) => ipcRenderer.invoke('mirror:fallback-h264', sessionId, device),
  preflightPaste: (sessionId) => ipcRenderer.invoke('clipboard:preflight-paste', sessionId),
  pushFiles: (serial, paths, targetDir) => ipcRenderer.invoke('transfer:push-files', serial, paths, targetDir),
  listDeviceFiles: (serial, remotePath) => ipcRenderer.invoke('files:list', serial, remotePath),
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
