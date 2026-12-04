import { describe, expect, it } from 'vitest'
import {
  appDisplayMetrics,
  buildAppDisplaySpec,
  estimateDensityDpi,
  FALLBACK_APP_DISPLAY_SPEC
} from './app-display'

describe('app window virtual display spec', () => {
  it("mirrors the phone's own screen: native resolution plus its real density", () => {
    expect(buildAppDisplaySpec({ width: 1080, height: 2400, densityDpi: 440 })).toBe('1072x2400/440')
    expect(buildAppDisplaySpec({ width: 1440, height: 3200, densityDpi: 560 })).toBe('1440x3200/560')
  })

  it('aligns the virtual display down to 16px blocks so strict hardware encoders accept it', () => {
    // 1220x2712 -> 1216x2704: well under 0.5% off, visually identical, but safe for the encoder.
    expect(appDisplayMetrics({ width: 1220, height: 2712, densityDpi: 480 })).toEqual({
      width: 1216,
      height: 2704,
      densityDpi: 480
    })
    expect(appDisplayMetrics({ width: 20, height: 30 })).toEqual({ width: 16, height: 16, densityDpi: 160 })
  })

  it('estimates a typical phone density when the device could not report one', () => {
    expect(buildAppDisplaySpec({ width: 1080, height: 2400 })).toBe('1072x2400/440')
    expect(buildAppDisplaySpec({ width: 720, height: 1600 })).toBe('720x1600/280')
    expect(estimateDensityDpi(1220, 2712)).toBe(480)
    // Stays within Android's documented density range.
    expect(estimateDensityDpi(320, 480)).toBe(160)
    expect(estimateDensityDpi(2160, 3840)).toBe(640)
  })

  it('falls back to a conservative spec when the screen metrics are unknown', () => {
    expect(buildAppDisplaySpec({})).toBe(FALLBACK_APP_DISPLAY_SPEC)
    expect(appDisplayMetrics({ width: 0, height: 2712 })).toEqual({ width: 720, height: 1280, densityDpi: 280 })
  })
})
