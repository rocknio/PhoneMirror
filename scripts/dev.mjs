#!/usr/bin/env node
/**
 * Development helper:
 * 1) Ensures scrcpy-server.jar & current-platform adb are present (auto-fetches if missing)
 * 2) Builds Go Core for current host platform
 * 3) Starts electron-vite dev
 */
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync, spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT_DIR = path.resolve(__dirname, '..')
const DESKTOP_DIR = path.join(ROOT_DIR, 'desktop')
const SCRCPY_JAR = path.join(DESKTOP_DIR, 'resources', 'scrcpy', 'scrcpy-server.jar')

if (!fs.existsSync(SCRCPY_JAR)) {
  console.log('[dev] scrcpy-server.jar not found; fetching verified runtime dependencies for current platform...')
  try {
    execFileSync(process.execPath, [path.join(__dirname, 'fetch-deps.mjs'), '--platform=current'], {
      cwd: ROOT_DIR,
      stdio: 'inherit'
    })
  } catch (err) {
    console.error(
      `[dev] Failed to fetch scrcpy-server.jar automatically (${err.message}). ` +
        `Please run 'node scripts/fetch-deps.mjs --platform=current' once network access is available.`
    )
    process.exit(1)
  }
}

execFileSync(process.execPath, [path.join(__dirname, 'build-core.mjs'), '--platform=current'], {
  cwd: ROOT_DIR,
  stdio: 'inherit'
})

const isWin = process.platform === 'win32'
// Node >= 18.20 blocks spawning .cmd/.bat without a shell (CVE-2024-27980), so Windows goes through
// cmd.exe with a single command string; with a shell, args would be concatenated unescaped (DEP0190).
const command = isWin ? 'pnpm.cmd run dev' : 'pnpm'
const args = isWin ? [] : ['run', 'dev']
const child = spawn(command, args, {
  cwd: DESKTOP_DIR,
  stdio: 'inherit',
  shell: isWin
})

child.on('exit', (code) => {
  process.exit(code ?? 0)
})
