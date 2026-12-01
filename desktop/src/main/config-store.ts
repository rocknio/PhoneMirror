import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type { AppConfig, DevicePreference, GeneralConfig } from '../shared/types'

export const DEFAULT_GENERAL_CONFIG: GeneralConfig = {
  language: 'system',
  theme: 'system',
  closeToTray: true,
  autoOpenOnSingleDevice: false,
  muteUnfocusedAudio: false,
  preferHevcOnWifi: true,
  customAdbPath: '',
  filePushTargetDir: '/sdcard/Download',
  screenshotMode: 'both',
  screenshotDir: ''
}

export const DEFAULT_DEVICE_PREFERENCE: DevicePreference = {
  alias: '',
  preset: 'balanced',
  customQuality: {
    maxSize: 1920,
    maxFps: 60,
    videoBitRate: 8_000_000
  },
  audioEnabled: true,
  audioRoute: 'pc',
  volume: 1.0,
  muted: false,
  screenOffOnMirror: false,
  stayAwake: true,
  clipboardSync: true,
  inputMode: 'hybrid',
  alwaysOnTop: false,
  toolbarPinned: true,
  ghostOpacity: 0.65
}

export function createDefaultAppConfig(): AppConfig {
  return {
    schemaVersion: 1,
    general: { ...DEFAULT_GENERAL_CONFIG },
    devices: {}
  }
}

export function sanitizeGeneralConfig(raw: Partial<GeneralConfig> | undefined): GeneralConfig {
  const g = raw ?? {}
  return {
    language: g.language === 'zh-CN' || g.language === 'en-US' || g.language === 'system' ? g.language : 'system',
    theme: g.theme === 'light' || g.theme === 'dark' || g.theme === 'system' ? g.theme : 'system',
    closeToTray: typeof g.closeToTray === 'boolean' ? g.closeToTray : DEFAULT_GENERAL_CONFIG.closeToTray,
    autoOpenOnSingleDevice:
      typeof g.autoOpenOnSingleDevice === 'boolean'
        ? g.autoOpenOnSingleDevice
        : DEFAULT_GENERAL_CONFIG.autoOpenOnSingleDevice,
    muteUnfocusedAudio:
      typeof g.muteUnfocusedAudio === 'boolean'
        ? g.muteUnfocusedAudio
        : DEFAULT_GENERAL_CONFIG.muteUnfocusedAudio,
    preferHevcOnWifi:
      typeof g.preferHevcOnWifi === 'boolean' ? g.preferHevcOnWifi : DEFAULT_GENERAL_CONFIG.preferHevcOnWifi,
    customAdbPath: typeof g.customAdbPath === 'string' ? g.customAdbPath : '',
    filePushTargetDir:
      typeof g.filePushTargetDir === 'string' && g.filePushTargetDir.trim()
        ? g.filePushTargetDir.trim()
        : DEFAULT_GENERAL_CONFIG.filePushTargetDir,
    screenshotMode:
      g.screenshotMode === 'both' || g.screenshotMode === 'clipboard' || g.screenshotMode === 'file'
        ? g.screenshotMode
        : 'both',
    screenshotDir: typeof g.screenshotDir === 'string' ? g.screenshotDir : ''
  }
}

export function sanitizeDevicePreference(raw: Partial<DevicePreference> | undefined): DevicePreference {
  const d = raw ?? {}
  const preset =
    d.preset === 'low_latency' || d.preset === 'balanced' || d.preset === 'high_quality' || d.preset === 'custom'
      ? d.preset
      : DEFAULT_DEVICE_PREFERENCE.preset
  const audioRoute =
    d.audioRoute === 'pc' || d.audioRoute === 'device' || d.audioRoute === 'both'
      ? d.audioRoute
      : d.audioEnabled === false
        ? 'device'
        : DEFAULT_DEVICE_PREFERENCE.audioRoute
  const inputMode = d.inputMode === 'uhid' ? 'uhid' : 'hybrid'
  const volume =
    typeof d.volume === 'number' && Number.isFinite(d.volume)
      ? Math.max(0, Math.min(1, d.volume))
      : DEFAULT_DEVICE_PREFERENCE.volume
  const ghostOpacity =
    typeof d.ghostOpacity === 'number' && Number.isFinite(d.ghostOpacity)
      ? Math.max(0.25, Math.min(1, d.ghostOpacity))
      : DEFAULT_DEVICE_PREFERENCE.ghostOpacity

  const rawCustom = d.customQuality
  const customQuality = {
    maxSize:
      typeof rawCustom?.maxSize === 'number' && Number.isFinite(rawCustom.maxSize)
        ? rawCustom.maxSize === 0
          ? 0
          : Math.max(640, Math.min(4096, Math.round(rawCustom.maxSize)))
        : 1920,
    maxFps:
      typeof rawCustom?.maxFps === 'number' && Number.isFinite(rawCustom.maxFps)
        ? Math.max(15, Math.min(144, Math.round(rawCustom.maxFps)))
        : 60,
    videoBitRate:
      typeof rawCustom?.videoBitRate === 'number' && Number.isFinite(rawCustom.videoBitRate)
        ? Math.max(1_000_000, Math.min(40_000_000, Math.round(rawCustom.videoBitRate)))
        : 8_000_000
  }

  const pref: DevicePreference = {
    alias: typeof d.alias === 'string' ? d.alias : '',
    preset,
    customQuality,
    audioEnabled: audioRoute !== 'device',
    audioRoute,
    volume,
    muted: typeof d.muted === 'boolean' ? d.muted : DEFAULT_DEVICE_PREFERENCE.muted,
    screenOffOnMirror:
      typeof d.screenOffOnMirror === 'boolean'
        ? d.screenOffOnMirror
        : DEFAULT_DEVICE_PREFERENCE.screenOffOnMirror,
    stayAwake: typeof d.stayAwake === 'boolean' ? d.stayAwake : DEFAULT_DEVICE_PREFERENCE.stayAwake,
    clipboardSync:
      typeof d.clipboardSync === 'boolean' ? d.clipboardSync : DEFAULT_DEVICE_PREFERENCE.clipboardSync,
    inputMode,
    alwaysOnTop: typeof d.alwaysOnTop === 'boolean' ? d.alwaysOnTop : DEFAULT_DEVICE_PREFERENCE.alwaysOnTop,
    toolbarPinned:
      typeof d.toolbarPinned === 'boolean' ? d.toolbarPinned : DEFAULT_DEVICE_PREFERENCE.toolbarPinned,
    ghostOpacity
  }

  if (d.windowBounds && typeof d.windowBounds.height === 'number' && Number.isFinite(d.windowBounds.height)) {
    pref.windowBounds = {
      height: Math.max(260, Math.round(d.windowBounds.height)),
      x: typeof d.windowBounds.x === 'number' && Number.isFinite(d.windowBounds.x) ? Math.round(d.windowBounds.x) : undefined,
      y: typeof d.windowBounds.y === 'number' && Number.isFinite(d.windowBounds.y) ? Math.round(d.windowBounds.y) : undefined
    }
  }
  return pref
}

export class ConfigStore {
  private readonly filePath: string
  private config: AppConfig

  constructor(userDataDir: string) {
    this.filePath = path.join(userDataDir, 'config.json')
    this.config = this.loadFromDisk()
  }

  private loadFromDisk(): AppConfig {
    try {
      if (!fs.existsSync(this.filePath)) {
        return createDefaultAppConfig()
      }
      const raw = JSON.parse(fs.readFileSync(this.filePath, 'utf8')) as Partial<AppConfig>
      const devices: Record<string, DevicePreference> = {}
      if (raw.devices && typeof raw.devices === 'object') {
        for (const [key, val] of Object.entries(raw.devices)) {
          devices[key] = sanitizeDevicePreference(val)
        }
      }
      return {
        schemaVersion: 1,
        general: sanitizeGeneralConfig(raw.general),
        devices
      }
    } catch {
      return createDefaultAppConfig()
    }
  }

  private saveAtomic(): void {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true })
    const unique = `${process.pid}.${Date.now()}.${crypto.randomBytes(4).toString('hex')}`
    const tmp = `${this.filePath}.tmp.${unique}`
    const payload = JSON.stringify(this.config, null, 2)
    try {
      fs.writeFileSync(tmp, payload, 'utf8')
      let lastErr: unknown = null
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          fs.renameSync(tmp, this.filePath)
          lastErr = null
          break
        } catch (err) {
          const code = (err as NodeJS.ErrnoException)?.code
          lastErr = err
          if (code === 'EPERM' || code === 'EBUSY' || code === 'EACCES') {
            // Brief spin wait for transient Windows Defender / antivirus lock before retrying rename.
            const until = Date.now() + 25 * (attempt + 1)
            while (Date.now() < until) {
              // intentional short synchronous wait
            }
            continue
          }
          break
        }
      }
      if (lastErr) {
        // Final fallback: direct overwrite if rename remains blocked on Windows.
        fs.writeFileSync(this.filePath, payload, 'utf8')
      }
    } finally {
      if (fs.existsSync(tmp)) {
        try {
          fs.unlinkSync(tmp)
        } catch {
          // ignore cleanup failure
        }
      }
    }
  }

  getConfig(): AppConfig {
    return {
      schemaVersion: this.config.schemaVersion,
      general: { ...this.config.general },
      devices: Object.fromEntries(
        Object.entries(this.config.devices).map(([k, v]) => [k, { ...v, windowBounds: v.windowBounds ? { ...v.windowBounds } : undefined }])
      )
    }
  }

  getGeneral(): GeneralConfig {
    return { ...this.config.general }
  }

  updateGeneral(patch: Partial<GeneralConfig>): GeneralConfig {
    this.config.general = sanitizeGeneralConfig({ ...this.config.general, ...patch })
    this.saveAtomic()
    return this.getGeneral()
  }

  getDevicePref(deviceKey: string): DevicePreference {
    const existing = this.config.devices[deviceKey]
    return existing
      ? { ...existing, windowBounds: existing.windowBounds ? { ...existing.windowBounds } : undefined }
      : { ...DEFAULT_DEVICE_PREFERENCE }
  }

  updateDevicePref(deviceKey: string, patch: Partial<DevicePreference>): DevicePreference {
    const merged = { ...this.getDevicePref(deviceKey), ...patch }
    this.config.devices[deviceKey] = sanitizeDevicePreference(merged)
    this.saveAtomic()
    return this.getDevicePref(deviceKey)
  }
}
