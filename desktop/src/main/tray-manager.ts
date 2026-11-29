import { Menu, Tray, nativeImage, type MenuItemConstructorOptions } from 'electron'
import fs from 'node:fs'
import path from 'node:path'
import { formatMirrorTitle } from '../shared/device-display'
import type { Device } from '../shared/types'
import { resolveResourcesBaseDir } from './core-manager'

export interface TrayManagerOptions {
  isZh: () => boolean
  onShowDashboard: () => void
  onMirrorDevice: (serial: string) => void
  onQuit: () => void
}

// Embedded valid 18x18 monochrome PNG template fallback (NativeImage supports PNG/JPEG, never SVG).
const FALLBACK_TRAY_PNG_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABIAAAASCAYAAABWzo5XAAAAKElEQVR42mNgoCH4TwKmr0GUqhk1aNSgwW/Qf2oY9B+PGH1dNDDFCABym2Sc2aSYXQAAAABJRU5ErkJggg=='

function loadTrayIcon(): Electron.NativeImage {
  try {
    const iconFile = path.join(resolveResourcesBaseDir(), 'icons', 'trayTemplate.png')
    if (fs.existsSync(iconFile)) {
      const fromFile = nativeImage.createFromPath(iconFile)
      if (!fromFile.isEmpty()) {
        if (process.platform === 'darwin') {
          fromFile.setTemplateImage(true)
        }
        return fromFile
      }
    }
  } catch {
    // Fall back to embedded PNG below
  }

  const fallback = nativeImage.createFromDataURL(FALLBACK_TRAY_PNG_DATA_URL)
  if (process.platform === 'darwin') {
    fallback.setTemplateImage(true)
  }
  return fallback
}

export class TrayManager {
  private readonly opts: TrayManagerOptions
  private tray: Tray | null = null
  private devices: Device[] = []

  constructor(opts: TrayManagerOptions) {
    this.opts = opts
  }

  init(): void {
    if (this.tray) return
    const icon = loadTrayIcon()
    this.tray = new Tray(icon)
    this.tray.setToolTip('PhoneMirror')
    this.tray.on('click', () => {
      if (process.platform !== 'darwin') {
        this.opts.onShowDashboard()
      }
    })
    this.tray.on('double-click', () => {
      this.opts.onShowDashboard()
    })
    this.rebuildMenu()
  }

  setDevices(devices: Device[]): void {
    this.devices = devices
    this.rebuildMenu()
  }

  rebuildMenu(): void {
    if (!this.tray) return
    const zh = this.opts.isZh()
    const readyDevices = this.devices.filter((d) => d.state === 'device')

    const deviceItems: MenuItemConstructorOptions[] =
      readyDevices.length > 0
        ? readyDevices.map((d) => ({
            label: `${formatMirrorTitle(d)} (${d.connectionType === 'wifi' ? 'Wi-Fi' : 'USB'})`,
            click: () => this.opts.onMirrorDevice(d.serial)
          }))
        : [
            {
              label: zh ? '未检测到已连接手机' : 'No connected Android devices',
              enabled: false
            }
          ]

    const menu = Menu.buildFromTemplate([
      {
        label: zh ? '打开 PhoneMirror 主控台' : 'Open PhoneMirror',
        click: () => this.opts.onShowDashboard()
      },
      { type: 'separator' },
      {
        label: zh ? '快速镜像设备' : 'Quick Mirror',
        enabled: false
      },
      ...deviceItems,
      { type: 'separator' },
      {
        label: zh ? '退出 PhoneMirror' : 'Quit PhoneMirror',
        click: () => this.opts.onQuit()
      }
    ])
    this.tray.setContextMenu(menu)
  }

  dispose(): void {
    if (this.tray) {
      this.tray.destroy()
      this.tray = null
    }
  }
}
