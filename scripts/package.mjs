#!/usr/bin/env node
/**
 * End-to-end packaging helper:
 * 1) Fetches & verifies scrcpy-server + adb binaries
 * 2) Cross-compiles Go Core (CGO_ENABLED=0)
 * 3) Builds Electron app & runs electron-builder for the target OS
 *
 * Usage:
 *   node scripts/package.mjs --target=mac|win
 */
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT_DIR = path.resolve(__dirname, '..')
const DESKTOP_DIR = path.join(ROOT_DIR, 'desktop')
const LOCK = JSON.parse(fs.readFileSync(path.join(__dirname, 'deps.lock.json'), 'utf8'))

let target = process.platform === 'win32' ? 'win' : 'mac'
for (const arg of process.argv.slice(2)) {
  if (arg.startsWith('--target=')) {
    target = arg.slice('--target='.length)
  }
}

const platforms = target === 'win' ? ['win32-x64'] : ['darwin-arm64', 'darwin-x64']
for (const plat of platforms) {
  execFileSync(process.execPath, [path.join(__dirname, 'fetch-deps.mjs'), `--platform=${plat}`], {
    cwd: ROOT_DIR,
    stdio: 'inherit'
  })
  execFileSync(process.execPath, [path.join(__dirname, 'build-core.mjs'), `--platform=${plat}`], {
    cwd: ROOT_DIR,
    stdio: 'inherit'
  })
}

// Assert all required runtime resources exist before invoking electron-builder (R1DM-010).
const requiredFiles = [
  path.join(ROOT_DIR, LOCK.scrcpy.dest),
  path.join(DESKTOP_DIR, 'resources', 'icons', target === 'win' ? 'icon.ico' : 'icon.icns'),
  path.join(DESKTOP_DIR, 'resources', 'icons', 'trayTemplate.png')
]
for (const plat of platforms) {
  const isWin = plat.startsWith('win32')
  requiredFiles.push(
    path.join(DESKTOP_DIR, 'resources', 'bin', plat, isWin ? 'phonemirror-core.exe' : 'phonemirror-core')
  )
  for (const f of LOCK.adb.platforms[plat].files) {
    requiredFiles.push(path.join(ROOT_DIR, f.dest))
  }
}
const missing = requiredFiles.filter((f) => !fs.existsSync(f))
if (missing.length > 0) {
  console.error('[package] Missing required runtime resources before packaging:\n - ' + missing.join('\n - '))
  process.exit(1)
}

const pnpmBin = process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm'
execFileSync(pnpmBin, ['run', target === 'win' ? 'package:win' : 'package:mac'], {
  cwd: DESKTOP_DIR,
  stdio: 'inherit'
})
