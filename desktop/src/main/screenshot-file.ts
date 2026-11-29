import fs from 'node:fs'
import path from 'node:path'

function sanitizeFilenameSegment(input: string): string {
  const cleaned = input.replace(/[^a-zA-Z0-9_-]+/g, '_').replace(/^_+|_+$/g, '')
  return cleaned || 'Android'
}

function formatTimestampWithMs(d: Date): string {
  const pad = (n: number, width = 2) => String(n).padStart(width, '0')
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}_${pad(d.getMilliseconds(), 3)}`
}

export function writeUniqueScreenshotFile(
  dir: string,
  deviceLabel: string,
  pngBuffer: Buffer,
  now = new Date()
): string {
  fs.mkdirSync(dir, { recursive: true })
  const baseName = `PhoneMirror_${sanitizeFilenameSegment(deviceLabel)}_${formatTimestampWithMs(now)}`
  for (let suffix = 0; suffix < 100; suffix++) {
    const fileName = suffix === 0 ? `${baseName}.png` : `${baseName}_${String(suffix).padStart(2, '0')}.png`
    const candidate = path.join(dir, fileName)
    try {
      fs.writeFileSync(candidate, pngBuffer, { flag: 'wx' })
      return candidate
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === 'EEXIST') {
        continue
      }
      throw err
    }
  }
  throw new Error('Failed to allocate unique screenshot filename')
}
