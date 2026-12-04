// Platform-native window chrome decisions. Pure data + predicates (no Electron imports) so the main
// process and the renderer — which draws its own caption buttons on Windows — share one source of truth.

import type { ToolKind } from './types'
import { MIRROR_TITLEBAR_HEIGHT } from './window-geometry'

export interface ChromePoint {
  x: number
  y: number
}

export interface MirrorWindowChrome {
  /** macOS: native traffic lights floating over the full-size content view. */
  titleBarStyle?: 'hiddenInset'
  trafficLightPosition?: ChromePoint
  /** Windows/Linux: fully frameless; the renderer draws Win11-style caption buttons instead. */
  frame?: false
  maximizable: boolean
  fullscreenable: boolean
}

/**
 * Chrome for aspect-locked mirror / app windows.
 * - macOS: real traffic lights (red close, yellow minimize). The green button stays disabled on purpose:
 *   AppKit's zoom applies `setAspectRatio` to the whole window, ignoring the title bar / toolbar extra
 *   size (measured ~3% distortion) and pins the window to the left screen edge; correcting the frame
 *   afterwards drops AppKit's zoom state so the button can no longer restore. True fullscreen would
 *   letterbox the canvas. Both remain deliberate non-goals until a proper design is chosen.
 * - Windows: frameless + renderer-drawn caption buttons. Native maximize stays off because it would
 *   stretch the aspect-locked canvas; the zoom button is implemented by the app instead.
 */
export function mirrorWindowChrome(platform: NodeJS.Platform): MirrorWindowChrome {
  if (platform === 'darwin') {
    return {
      titleBarStyle: 'hiddenInset',
      // 12px buttons centered vertically within the slim title bar.
      trafficLightPosition: { x: 12, y: Math.round((MIRROR_TITLEBAR_HEIGHT - 12) / 2) },
      maximizable: false,
      fullscreenable: false
    }
  }
  return { frame: false, maximizable: false, fullscreenable: false }
}

/** True when the renderer must draw its own caption buttons (minimize / zoom / close). */
export function usesCustomCaptionButtons(platform: NodeJS.Platform): boolean {
  return platform !== 'darwin'
}

export interface AppWindowChrome {
  titleBarStyle?: 'hiddenInset'
  trafficLightPosition?: ChromePoint
  vibrancy?: 'sidebar'
  backgroundMaterial?: 'mica'
  /** Windows/Linux: keep the menu bar out of sight until Alt is pressed. */
  autoHideMenuBar?: boolean
}

/** Chrome for regular app windows (dashboard, tool windows): native controls on every platform. */
export function appWindowChrome(platform: NodeJS.Platform): AppWindowChrome {
  if (platform === 'darwin') {
    return {
      titleBarStyle: 'hiddenInset',
      trafficLightPosition: { x: 14, y: 14 },
      vibrancy: 'sidebar'
    }
  }
  if (platform === 'win32') {
    // No menu bar row. Packaged builds have no menu at all (see `keepsApplicationMenu`); dev builds keep
    // its shortcuts with the bar hidden until Alt is pressed.
    return { backgroundMaterial: 'mica', autoHideMenuBar: true }
  }
  return {}
}

/**
 * Whether Electron's application menu stays installed.
 * - macOS: always. It is the system menu bar (there is no in-window menu row), and Cmd+C/V route through it.
 * - Windows/Linux: dev builds only, where the default menu supplies the reload / DevTools shortcuts. Packaged
 *   builds remove it: these windows carry native chrome, and text-editing shortcuts are handled by Chromium.
 */
export function keepsApplicationMenu(platform: NodeJS.Platform, isPackaged: boolean): boolean {
  return platform === 'darwin' || !isPackaged
}

/** Height of the in-content title bar used by macOS app windows (hiddenInset needs a draggable strip). */
export const APP_TITLEBAR_HEIGHT = 48

export interface ToolWindowSize {
  width: number
  height: number
  minWidth: number
  minHeight: number
}

export const TOOL_WINDOW_SIZES: Record<ToolKind, ToolWindowSize> = {
  files: { width: 760, height: 560, minWidth: 520, minHeight: 400 },
  apps: { width: 440, height: 640, minWidth: 360, minHeight: 420 },
  media: { width: 960, height: 640, minWidth: 560, minHeight: 420 }
}
