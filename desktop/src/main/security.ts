import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const PRODUCTION_CSP = [
  "default-src 'self'",
  "script-src 'self' blob: data:",
  "style-src 'self' 'unsafe-inline'",
  "connect-src 'self' ws://127.0.0.1:* http://127.0.0.1:*",
  "worker-src 'self' blob: data:",
  "img-src 'self' data: blob: http://127.0.0.1:*",
  "media-src 'self' blob: http://127.0.0.1:*",
  "object-src 'none'",
  "base-uri 'self'"
].join('; ')

export const DEV_CSP = [
  "default-src 'self' http://localhost:* http://127.0.0.1:*",
  "script-src 'self' 'unsafe-inline' 'unsafe-eval' http://localhost:* http://127.0.0.1:* blob: data:",
  "style-src 'self' 'unsafe-inline' http://localhost:* http://127.0.0.1:*",
  "connect-src 'self' ws://127.0.0.1:* ws://localhost:* http://127.0.0.1:* http://localhost:*",
  "worker-src 'self' blob: data:",
  "img-src 'self' data: blob: http://127.0.0.1:* http://localhost:*",
  "media-src 'self' blob: http://127.0.0.1:* http://localhost:*"
].join('; ')

/**
 * Strictly validates that rawUrl points either to the exact dev-server origin (when devUrl is set)
 * or to the application's own compiled renderer/index.html file (R2DM-003).
 */
export function isTrustedAppUrl(
  rawUrl: string,
  rendererIndexPath: string,
  devUrl?: string,
  platform: NodeJS.Platform = process.platform
): boolean {
  if (!rawUrl || typeof rawUrl !== 'string') return false
  try {
    const parsed = new URL(rawUrl)
    if (devUrl) {
      const expected = new URL(devUrl)
      return parsed.origin === expected.origin
    }
    if (parsed.protocol !== 'file:') return false
    const targetPath = path.resolve(fileURLToPath(parsed))
    const expectedPath = path.resolve(rendererIndexPath)
    if (platform === 'win32') {
      return targetPath.toLowerCase() === expectedPath.toLowerCase()
    }
    return targetPath === expectedPath
  } catch {
    return false
  }
}

/**
 * Strips case-insensitive duplicate Content-Security-Policy keys before injecting a single header (R2DM-002).
 */
export function withSingleCSPHeader(
  headers: Record<string, string[]> | undefined,
  cspValue: string
): Record<string, string[]> {
  const next: Record<string, string[]> = {}
  if (headers) {
    for (const [k, v] of Object.entries(headers)) {
      if (k.toLowerCase() === 'content-security-policy') continue
      next[k] = v
    }
  }
  next['Content-Security-Policy'] = [cspValue]
  return next
}
