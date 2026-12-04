import type { Device } from './types'

type ScreenMetrics = Pick<Device, 'width' | 'height' | 'densityDpi'>

/** Conservative spec for devices whose screen metrics could not be probed. */
export const FALLBACK_APP_DISPLAY_SPEC = '720x1280/280'

// Hardware video encoders commonly require dimensions to be multiples of a 16x16 macroblock. A virtual
// display feeds its encoder at its exact size (unlike the main display, which scrcpy aligns itself), so an
// unaligned request could make the session fail to start on stricter encoders.
const ENCODER_BLOCK = 16

function alignDown(value: number): number {
  return Math.max(ENCODER_BLOCK, Math.floor(value / ENCODER_BLOCK) * ENCODER_BLOCK)
}

/**
 * Estimates a plausible density from the resolution for devices that failed to report one.
 * Typical phones are about 400dp along their shortest edge; the result snaps to Android's 20dpi
 * steps and stays inside the documented 160..640 range (1080p -> 440, 720p -> 280).
 */
export function estimateDensityDpi(width: number, height: number): number {
  const shortest = Math.min(width, height)
  if (!Number.isFinite(shortest) || shortest <= 0) return 160
  const snapped = Math.round((shortest * 160) / 400 / 20) * 20
  return Math.max(160, Math.min(640, snapped))
}

/**
 * Screen metrics for an app window's virtual display. It mirrors the phone's own screen — resolution
 * (encoder-aligned) and density — so apps render exactly as on the device instead of on a low-res
 * display with oversized UI.
 */
export function appDisplayMetrics(device: ScreenMetrics): { width: number; height: number; densityDpi: number } {
  if (!device.width || !device.height) {
    return { width: 720, height: 1280, densityDpi: 280 }
  }
  return {
    width: alignDown(device.width),
    height: alignDown(device.height),
    densityDpi: device.densityDpi || estimateDensityDpi(device.width, device.height)
  }
}

/** scrcpy `new_display=WxH/DPI` option value for an app window. */
export function buildAppDisplaySpec(device: ScreenMetrics): string {
  const m = appDisplayMetrics(device)
  return `${m.width}x${m.height}/${m.densityDpi}`
}
