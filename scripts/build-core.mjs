#!/usr/bin/env node
/**
 * Cross-compile pure Go (CGO_ENABLED=0) phonemirror-core binary into desktop/resources/bin/<platform>/.
 * Usage:
 *   node scripts/build-core.mjs --platform=current|all|darwin-arm64|darwin-x64|win32-x64
 */
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT_DIR = path.resolve(__dirname, '..')
const CORE_DIR = path.join(ROOT_DIR, 'core')

const TARGETS = {
  'darwin-arm64': { goos: 'darwin', goarch: 'arm64', outName: 'phonemirror-core' },
  'darwin-x64': { goos: 'darwin', goarch: 'amd64', outName: 'phonemirror-core' },
  'win32-x64': { goos: 'windows', goarch: 'amd64', outName: 'phonemirror-core.exe' }
}

function resolveCurrentPlatform() {
  if (process.platform === 'darwin') {
    return process.arch === 'arm64' ? 'darwin-arm64' : 'darwin-x64'
  }
  if (process.platform === 'win32') {
    return 'win32-x64'
  }
  throw new Error(`Unsupported host platform: ${process.platform}-${process.arch}`)
}

function parsePlatform(argv) {
  let platform = 'current'
  for (const arg of argv) {
    if (arg.startsWith('--platform=')) {
      platform = arg.slice('--platform='.length)
    }
  }
  return platform
}

function buildTarget(key) {
  const spec = TARGETS[key]
  if (!spec) {
    throw new Error(`Unknown target platform "${key}". Valid: ${Object.keys(TARGETS).join(', ')}`)
  }
  const outDir = path.join(ROOT_DIR, 'desktop', 'resources', 'bin', key)
  fs.mkdirSync(outDir, { recursive: true })
  const outFile = path.join(outDir, spec.outName)

  console.log(`[build-core] Building ${key} (${spec.goos}/${spec.goarch}, CGO_ENABLED=0) -> ${path.relative(ROOT_DIR, outFile)}`)
  execFileSync('go', ['build', '-trimpath', '-ldflags=-s -w', '-o', outFile, './cmd/phonemirror-core'], {
    cwd: CORE_DIR,
    stdio: 'inherit',
    env: {
      ...process.env,
      CGO_ENABLED: '0',
      GOOS: spec.goos,
      GOARCH: spec.goarch
    }
  })

  const sizeMB = (fs.statSync(outFile).size / (1024 * 1024)).toFixed(2)
  console.log(`[build-core] OK ${key} (${sizeMB} MB)`)
}

const platformArg = parsePlatform(process.argv.slice(2))
const list = platformArg === 'all'
  ? Object.keys(TARGETS)
  : [platformArg === 'current' ? resolveCurrentPlatform() : platformArg]

for (const key of list) {
  buildTarget(key)
}
