import { describe, expect, it } from 'vitest'
import { formatDeviceDisplayName, formatMirrorTitle, getDeviceBrand, getDeviceModelText } from './device-display'
import {
  AMETA_CTRL_ON,
  AMETA_META_ON,
  ANDROID_KEY_CODE_MAP,
  DOM_CODE_TO_HID_USAGE,
  mapDOMKeyToAndroid
} from './keymap'
import {
  computeRotatedBounds,
  computeToolbarPinBounds,
  computeWindowSizeForVideo,
  computeZoomBounds,
  constrainResizeBounds,
  MIRROR_PINNED_TOOLBAR_WIDTH,
  MIRROR_TITLEBAR_HEIGHT
} from './window-geometry'

describe('keymap & macOS Cmd -> Android Ctrl remapping', () => {
  it('remaps macOS Cmd+C/V/X/A/Z to Android Ctrl shortcuts', () => {
    const paste = mapDOMKeyToAndroid(
      { code: 'KeyV', metaKey: true, ctrlKey: false, shiftKey: false, altKey: false },
      true
    )
    expect(paste).not.toBeNull()
    expect(paste!.keycode).toBe(ANDROID_KEY_CODE_MAP.KeyV)
    expect(paste!.metaState & AMETA_CTRL_ON).toBeTruthy()
    expect(paste!.metaState & AMETA_META_ON).toBe(0)
    expect(paste!.isPasteShortcut).toBe(true)
    expect(paste!.isMacCmdRemapped).toBe(true)
  })

  it('keeps Windows Ctrl+V as native Ctrl paste shortcut and maps Numpad keys (R1DM-017)', () => {
    const paste = mapDOMKeyToAndroid(
      { code: 'KeyV', metaKey: false, ctrlKey: true, shiftKey: false, altKey: false },
      false
    )
    expect(paste?.isPasteShortcut).toBe(true)
    expect(paste?.isMacCmdRemapped).toBe(false)
    expect(ANDROID_KEY_CODE_MAP.Numpad5).toBe(149)
    expect(ANDROID_KEY_CODE_MAP.NumpadAdd).toBe(157)
    expect(DOM_CODE_TO_HID_USAGE.Numpad5).toBe(0x5d)
  })
})

describe('mirror window aspect-ratio lock & rotation geometry', () => {
  const workArea = { x: 0, y: 0, width: 1920, height: 1080 }

  it('computes exact black-bar-free window size for portrait video with and without pinned toolbar', () => {
    const floating = computeWindowSizeForVideo(1080, 2400, 800, false, workArea)
    expect(floating.canvasHeight).toBe(800)
    expect(floating.canvasWidth).toBe(360)
    expect(floating.width).toBe(360)
    expect(floating.height).toBe(800 + MIRROR_TITLEBAR_HEIGHT)

    const pinned = computeWindowSizeForVideo(1080, 2400, 800, true, workArea)
    expect(pinned.width).toBe(360 + MIRROR_PINNED_TOOLBAR_WIDTH)
    expect(pinned.height).toBe(800 + MIRROR_TITLEBAR_HEIGHT)
  })

  it('constrains arbitrary user drag resize to exact video aspect ratio', () => {
    const curr = { x: 100, y: 100, width: 360, height: 828 }
    const proposed = { x: 100, y: 100, width: 540, height: 828 }
    const next = constrainResizeBounds(curr, proposed, 1080, 2400, false, workArea)
    const canvasW = next.width
    const canvasH = next.height - MIRROR_TITLEBAR_HEIGHT
    expect(canvasW / canvasH).toBeCloseTo(1080 / 2400, 2)
  })

  it('smoothly rotates portrait -> landscape while staying inside display workArea', () => {
    const curr = { x: 700, y: 120, width: 360, height: 828 }
    const rotated = computeRotatedBounds(curr, 1080, 2400, 2400, 1080, false, workArea)
    const canvasW = rotated.width
    const canvasH = rotated.height - MIRROR_TITLEBAR_HEIGHT
    expect(canvasW / canvasH).toBeCloseTo(2400 / 1080, 2)
    expect(rotated.x).toBeGreaterThanOrEqual(workArea.x)
    expect(rotated.y).toBeGreaterThanOrEqual(workArea.y)
    expect(rotated.x + rotated.width).toBeLessThanOrEqual(workArea.width)
    expect(rotated.y + rotated.height).toBeLessThanOrEqual(workArea.height)
  })

  it('anchors opposite edge when resizing from left/top edge and clamps pinned toolbar inside workArea (R1DM-009)', () => {
    const curr = { x: 400, y: 100, width: 360, height: 828 }
    // User drags left edge leftward by 90px
    const proposedLeft = { x: 310, y: 100, width: 450, height: 828 }
    const resizedLeft = constrainResizeBounds(curr, proposedLeft, 1080, 2400, false, workArea, 'left')
    // Right edge must remain anchored at curr.x + curr.width = 760
    expect(resizedLeft.x + resizedLeft.width).toBe(curr.x + curr.width)

    // Pinning toolbar near right edge shifts window left so it never overflows workArea
    const nearRight = { x: 1560, y: 100, width: 360, height: 828 }
    const pinned = computeToolbarPinBounds(nearRight, true, workArea)
    expect(pinned.width).toBe(360 + MIRROR_PINNED_TOOLBAR_WIDTH)
    expect(pinned.x + pinned.width).toBeLessThanOrEqual(workArea.x + workArea.width)

    // Resizing must never push the window title bar below the visible workArea
    const bottomProposed = { x: 200, y: 1060, width: 420, height: 960 }
    const clamped = constrainResizeBounds(curr, bottomProposed, 1080, 2400, false, workArea, 'bottom-right')
    expect(clamped.y).toBeLessThan(workArea.y + workArea.height - 60)
  })
})

describe('mirror window zoom (aspect-locked maximize) geometry', () => {
  const workArea = { x: 0, y: 0, width: 1920, height: 1080 }

  it('fits a portrait phone to the workArea height and centers it horizontally without distortion', () => {
    const zoomed = computeZoomBounds(1080, 2400, false, workArea)

    const canvasW = zoomed.width
    const canvasH = zoomed.height - MIRROR_TITLEBAR_HEIGHT
    expect(canvasW / canvasH).toBeCloseTo(1080 / 2400, 3)
    // Height-limited: uses the full workArea height (within rounding) ...
    expect(zoomed.height).toBeLessThanOrEqual(workArea.height)
    expect(zoomed.height).toBeGreaterThanOrEqual(workArea.height - 2)
    // ... and is centered.
    expect(zoomed.y).toBeGreaterThanOrEqual(0)
    expect(Math.abs(zoomed.x + zoomed.width / 2 - workArea.width / 2)).toBeLessThanOrEqual(1)
  })

  it('fits a landscape phone to the workArea width and centers it vertically', () => {
    const zoomed = computeZoomBounds(2400, 1080, false, workArea)

    const canvasH = zoomed.height - MIRROR_TITLEBAR_HEIGHT
    expect(zoomed.width / canvasH).toBeCloseTo(2400 / 1080, 3)
    expect(zoomed.width).toBeLessThanOrEqual(workArea.width)
    expect(zoomed.width).toBeGreaterThanOrEqual(workArea.width - 2)
    expect(zoomed.x).toBe(0)
    expect(Math.abs(zoomed.y + zoomed.height / 2 - workArea.height / 2)).toBeLessThanOrEqual(1)
  })

  it('adds the pinned toolbar rail outside the canvas ratio', () => {
    const zoomed = computeZoomBounds(1080, 2400, true, workArea)
    const canvasW = zoomed.width - MIRROR_PINNED_TOOLBAR_WIDTH
    const canvasH = zoomed.height - MIRROR_TITLEBAR_HEIGHT
    expect(canvasW / canvasH).toBeCloseTo(1080 / 2400, 3)
    expect(zoomed.x + zoomed.width).toBeLessThanOrEqual(workArea.width)
  })

  it('centers within a secondary display workArea that does not start at the origin', () => {
    const secondary = { x: 1440, y: 100, width: 1600, height: 900 }
    const zoomed = computeZoomBounds(1080, 2400, false, secondary)

    expect(zoomed.x).toBeGreaterThanOrEqual(secondary.x)
    expect(zoomed.y).toBeGreaterThanOrEqual(secondary.y)
    expect(zoomed.x + zoomed.width).toBeLessThanOrEqual(secondary.x + secondary.width)
    expect(zoomed.y + zoomed.height).toBeLessThanOrEqual(secondary.y + secondary.height)
    expect(Math.abs(zoomed.x + zoomed.width / 2 - (secondary.x + secondary.width / 2))).toBeLessThanOrEqual(1)
  })

  it('leaves the default 92% workArea cap untouched for normal (non-zoomed) sizing', () => {
    const capped = computeWindowSizeForVideo(1080, 2400, 5000, false, workArea)
    expect(capped.height).toBeLessThanOrEqual(Math.floor(workArea.height * 0.92))
  })
})

describe('device brand & model display formatting', () => {
  it('formats brand, marketName, and hardware model cleanly without duplicating brand prefix', () => {
    const redmi = {
      serial: '9PH67DKVXKJRFEMN',
      deviceKey: '9PH67DKVXKJRFEMN',
      state: 'device',
      connectionType: 'wifi' as const,
      manufacturer: 'Xiaomi',
      brand: 'Redmi',
      marketName: 'Redmi Note 14 Pro',
      model: '24090RA29C',
      supported: true,
      audioSupported: true
    }
    expect(getDeviceBrand(redmi)).toBe('Redmi')
    expect(getDeviceModelText(redmi)).toBe('Redmi Note 14 Pro (24090RA29C)')
    expect(formatDeviceDisplayName(redmi)).toBe('Redmi Note 14 Pro (24090RA29C)')
    expect(formatMirrorTitle(redmi)).toBe('Redmi Note 14 Pro · 24090RA29C')

    const pixel = {
      serial: 'SER_PIXEL',
      deviceKey: 'SER_PIXEL',
      state: 'device',
      connectionType: 'usb' as const,
      manufacturer: 'Google',
      brand: 'google',
      model: 'Pixel 8',
      supported: true,
      audioSupported: true
    }
    expect(getDeviceBrand(pixel)).toBe('Google')
    expect(formatDeviceDisplayName(pixel)).toBe('Google Pixel 8')
    expect(formatMirrorTitle(pixel)).toBe('Google Pixel 8')
    expect(formatMirrorTitle(pixel, 'My Test Phone')).toBe('My Test Phone')
  })
})
