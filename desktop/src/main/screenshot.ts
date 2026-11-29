import { app, clipboard, nativeImage } from 'electron'
import path from 'node:path'
import type { ScreenshotMode, ScreenshotResult } from '../shared/types'
import { writeUniqueScreenshotFile } from './screenshot-file'

export { writeUniqueScreenshotFile }

export function resolveScreenshotDir(customDir: string): string {
  if (customDir && customDir.trim()) {
    return customDir.trim()
  }
  const pictures = app.getPath('pictures')
  return path.join(pictures, 'PhoneMirror')
}

export function handleScreenshotOutput(
  pngBuffer: Buffer,
  deviceLabel: string,
  mode: ScreenshotMode,
  customDir: string
): ScreenshotResult {
  if (!pngBuffer || pngBuffer.length < 8) {
    throw new Error('Empty or invalid PNG screenshot payload')
  }

  let copiedToClipboard = false
  let savedPath: string | undefined

  if (mode === 'both' || mode === 'clipboard') {
    const img = nativeImage.createFromBuffer(pngBuffer)
    if (img.isEmpty()) {
      throw new Error('Failed to decode PNG screenshot image')
    }
    clipboard.writeImage(img)
    copiedToClipboard = true
  }

  if (mode === 'both' || mode === 'file') {
    const dir = resolveScreenshotDir(customDir)
    savedPath = writeUniqueScreenshotFile(dir, deviceLabel, pngBuffer)
  }

  return { copiedToClipboard, savedPath }
}
