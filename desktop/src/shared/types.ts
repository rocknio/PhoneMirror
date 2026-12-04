export type PresetId = 'low_latency' | 'balanced' | 'high_quality' | 'custom'
export type AudioRoute = 'pc' | 'device' | 'both'
export type InputMode = 'hybrid' | 'uhid'
export type ScreenshotMode = 'both' | 'clipboard' | 'file'
export type LanguagePreference = 'system' | 'zh-CN' | 'en-US'
export type ThemePreference = 'system' | 'light' | 'dark'
export type SessionState =
  | 'IDLE'
  | 'STARTING'
  | 'STREAMING'
  | 'RECONNECTING'
  | 'DISCONNECTED_WAIT_MANUAL'
  | 'CLOSING'
  | 'CLOSED'
  | 'ERROR'

export type ErrorCode =
  | 'ERR_UNAUTHORIZED'
  | 'ERR_INVALID_REQUEST'
  | 'ERR_NOT_FOUND'
  | 'ERR_INTERNAL'
  | 'ERR_ADB_NOT_FOUND'
  | 'ERR_ADB_DAEMON_FAILED'
  | 'ERR_DEVICE_UNAUTHORIZED'
  | 'ERR_DEVICE_OFFLINE'
  | 'ERR_ANDROID_UNSUPPORTED'
  | 'ERR_WIRELESS_PAIR_FAILED'
  | 'ERR_WIRELESS_CONNECT_FAILED'
  | 'ERR_SCRCPY_PUSH_FAILED'
  | 'ERR_SESSION_START_TIMEOUT'
  | 'ERR_APK_INSTALL_FAILED'
  | 'ERR_FILE_PUSH_FAILED'
  | 'ERR_SCREENSHOT_FAILED'
  | 'ERR_CORE_NOT_READY'

export type WarningCode =
  | 'WARN_INPUT_PERMISSION_DENIED'
  | 'WARN_AUDIO_UNAVAILABLE'
  | 'WARN_VIDEO_FALLBACK_H264'

export const SCRCPY_SERVER_VERSION = '3.3.4'

export type RomVendor = 'xiaomi' | 'oppo' | 'vivo' | 'huawei' | 'generic'

export interface Device {
  serial: string
  deviceKey: string
  state: string // 'device' | 'unauthorized' | 'offline' | ...
  connectionType: 'usb' | 'wifi'
  manufacturer?: string
  brand?: string
  marketName?: string
  vendor?: RomVendor | string
  model?: string
  product?: string
  androidVersion?: string
  sdkInt?: number
  supported: boolean
  audioSupported: boolean
  width?: number
  height?: number
  /** Effective display density in dpi (override > physical); absent when the device could not report it. */
  densityDpi?: number
  ipAddress?: string
  transportId?: string
  connectionTypes?: Array<'usb' | 'wifi'>
  wirelessSerials?: string[]
}

export interface MdnsDevice {
  instanceName: string
  serviceType: 'connect' | 'pairing'
  host: string
  ip: string
  port: number
  address: string
  lastSeenUnix: number
}

export interface DaemonStatus {
  connected: boolean
  source: string
  path: string
  port: number
  version: number
}

export interface SessionConfigRequest {
  serial: string
  preset: PresetId
  maxSize: number
  maxFps: number
  videoBitRate: number
  videoCodec: 'h264' | 'h265'
  videoEncoder?: string
  audioEnabled: boolean
  audioRoute?: AudioRoute
  screenOff: boolean
  stayAwake: boolean
  clipboardSync: boolean
  inputMode: InputMode
  displayId?: number
  newDisplaySpec?: string
  startApp?: string
  appName?: string
}

export interface SessionPatch {
  screenOff?: boolean
  stayAwake?: boolean
  clipboardSync?: boolean
  inputMode?: InputMode
}

export interface SessionSummary {
  sessionId: string
  serial: string
  deviceKey: string
  state: SessionState
  videoCodec: 'h264' | 'h265' | string
  width: number
  height: number
  audioActive: boolean
  audioRoute?: AudioRoute
  screenOff: boolean
  stayAwake: boolean
  clipboardSync: boolean
  inputMode: InputMode
  appPackage?: string
  appName?: string
  reconnectAttempt: number
  pendingRestartFields?: string[]
}

export interface QRPairSession {
  id: string
  serviceName: string
  password: string
  qrPayload: string
  state: 'waiting' | 'pairing' | 'paired' | 'failed' | 'canceled'
  pairedAddr?: string
  error?: string
  expiresAtUnixMs: number
}

export interface InstalledApp {
  name: string
  package: string
  system: boolean
}

export interface DeviceEncoder {
  codec: 'h264' | 'h265' | 'av1' | string
  name: string
  hardware: boolean
}

export interface UpdateCheckResult {
  currentVersion: string
  latestVersion: string
  hasUpdate: boolean
  releaseUrl: string
  releaseNotes?: string
  publishedAt?: string
}

export interface CreateSessionResponse {
  sessionId: string
  wsPath: string
  device: Device
  session: SessionSummary
}

export interface RemoteFileEntry {
  name: string
  path: string
  isDir: boolean
  size: number
  mode: number
  mtimeUnix: number
}

export interface MediaItem {
  name: string
  path: string
  album: 'camera' | 'screenshots' | 'pictures' | 'movies' | 'download' | string
  kind: 'image' | 'video'
  mimeType: string
  size: number
  mtimeUnix: number
  durationMs?: number
  thumbPath?: string
  thumbUrl: string
  contentUrl: string
}

export interface TransferTask {
  taskId: string
  kind: 'file_push' | 'file_pull' | 'apk_install'
  serial: string
  state: 'pending' | 'running' | 'completed' | 'failed' | 'canceled'
  stage?: string
  progress: number
  bytesSent?: number
  totalBytes?: number
  targetDir?: string
  fileName?: string
  uploadedPaths?: string[]
  savedPaths?: string[]
  errorCode?: string
  errorMessage?: string
  updatedAtUnixMs: number
}

export interface ControlEvent {
  type:
    | 'devices_updated'
    | 'session_state_changed'
    | 'transfer_progress'
    | 'device_clipboard_changed'
    | 'session_warning'
  connected?: Device[]
  discovered?: MdnsDevice[]
  sessionId?: string
  serial?: string
  state?: SessionState
  reason?: string
  task?: TransferTask
  text?: string
  hash?: string
  code?: string
  vendor?: string
  message?: string
}

export interface GeneralConfig {
  language: LanguagePreference
  theme: ThemePreference
  closeToTray: boolean
  autoOpenOnSingleDevice: boolean
  muteUnfocusedAudio: boolean
  preferHevcOnWifi: boolean
  customAdbPath: string
  filePushTargetDir: string
  screenshotMode: ScreenshotMode
  screenshotDir: string
}

export interface WindowBoundsPref {
  x?: number
  y?: number
  height: number
}

export interface CustomQualityConfig {
  maxSize: number // 0 = native, else e.g. 1280, 1600, 1920, 2560
  maxFps: number // 30 | 60 | 90 | 120
  videoBitRate: number // bps, e.g. 2_000_000 .. 24_000_000
}

export interface DevicePreference {
  alias: string
  preset: PresetId
  customQuality?: CustomQualityConfig
  audioEnabled: boolean
  audioRoute: AudioRoute
  volume: number
  muted: boolean
  screenOffOnMirror: boolean
  stayAwake: boolean
  clipboardSync: boolean
  inputMode: InputMode
  alwaysOnTop: boolean
  toolbarPinned: boolean
  ghostOpacity: number // 0.25 .. 1.0
  windowBounds?: WindowBoundsPref
}

export interface AppConfig {
  schemaVersion: number
  general: GeneralConfig
  devices: Record<string, DevicePreference>
}

export interface MirrorBootstrap {
  sessionId: string
  serial: string
  device: Device
  session: SessionSummary
  wsUrl: string
  devicePref: DevicePreference
  general: GeneralConfig
  platform: NodeJS.Platform
}

/** Auxiliary tool windows opened for a device (each one is a singleton per kind + serial). */
export type ToolKind = 'files' | 'apps' | 'media'

export interface ScreenshotResult {
  copiedToClipboard: boolean
  savedPath?: string
}

export interface SessionStatsPayload {
  fps: number
  bitrateKbps: number
  audioActive: boolean
  state: SessionState
  reconnectAttempt: number
  screenOff: boolean
}

export interface SessionAlertPayload {
  code: WarningCode | string
  vendor?: RomVendor | string
  message: string
}

export interface APIErrorBody {
  code: ErrorCode | string
  message: string
  details?: Record<string, unknown>
}

export interface APIEnvelope<T> {
  ok: boolean
  data?: T
  error?: APIErrorBody
}
