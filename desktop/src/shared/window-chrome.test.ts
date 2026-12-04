import { describe, expect, it } from 'vitest'
import { appWindowChrome, mirrorWindowChrome, TOOL_WINDOW_SIZES, usesCustomCaptionButtons } from './window-chrome'

describe('platform-native window chrome', () => {
  it('gives macOS mirror windows native traffic lights while keeping fullscreen and zoom off', () => {
    const chrome = mirrorWindowChrome('darwin')
    expect(chrome.titleBarStyle).toBe('hiddenInset')
    // 12px buttons centered inside the 28px title bar.
    expect(chrome.trafficLightPosition).toEqual({ x: 12, y: 8 })
    // AppKit's zoom distorts an aspect-locked window (ignores the chrome extra size), so the green
    // button stays disabled until a proper zoom/fullscreen design lands; fullscreen would letterbox.
    expect(chrome.maximizable).toBe(false)
    expect(chrome.fullscreenable).toBe(false)
    expect(chrome.frame).toBeUndefined()
    expect(usesCustomCaptionButtons('darwin')).toBe(false)
  })

  it('keeps Windows mirror windows frameless so the renderer draws Win11 caption buttons', () => {
    const chrome = mirrorWindowChrome('win32')
    expect(chrome.frame).toBe(false)
    expect(chrome.titleBarStyle).toBeUndefined()
    expect(chrome.trafficLightPosition).toBeUndefined()
    // Native maximize would stretch the aspect-locked canvas; zoom is handled by the app.
    expect(chrome.maximizable).toBe(false)
    expect(chrome.fullscreenable).toBe(false)
    expect(usesCustomCaptionButtons('win32')).toBe(true)
  })

  it('shares the dashboard chrome with tool windows on every platform', () => {
    expect(appWindowChrome('darwin')).toEqual({
      titleBarStyle: 'hiddenInset',
      trafficLightPosition: { x: 14, y: 14 },
      vibrancy: 'sidebar'
    })
    expect(appWindowChrome('win32')).toEqual({ backgroundMaterial: 'mica' })
    expect(appWindowChrome('linux')).toEqual({})
  })

  it('defines sane default sizes for every tool window kind', () => {
    for (const kind of ['files', 'apps', 'media'] as const) {
      const size = TOOL_WINDOW_SIZES[kind]
      expect(size.minWidth).toBeLessThanOrEqual(size.width)
      expect(size.minHeight).toBeLessThanOrEqual(size.height)
      expect(size.width).toBeGreaterThan(0)
    }
  })
})
