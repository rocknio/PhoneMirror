#!/usr/bin/env node
/**
 * Fetch and SHA-256 verify official scrcpy-server and platform-tools (adb) binaries.
 * Usage:
 *   node scripts/fetch-deps.mjs --platform=current|all|darwin-arm64|darwin-x64|win32-x64 [--dry-run] [--update-lock]
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT_DIR = path.resolve(__dirname, '..')
const LOCK_PATH = path.join(__dirname, 'deps.lock.json')
const CACHE_DIR = path.join(ROOT_DIR, '.cache', 'deps')
const SHA256_RE = /^[0-9a-f]{64}$/i

function parseArgs(argv) {
  let platform = 'current'
  let updateLock = false
  let dryRun = false
  for (const arg of argv) {
    if (arg.startsWith('--platform=')) {
      platform = arg.slice('--platform='.length)
    } else if (arg === '--update-lock') {
      updateLock = true
    } else if (arg === '--dry-run') {
      dryRun = true
    }
  }
  return { platform, updateLock, dryRun }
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

function sha256File(filePath) {
  const hash = crypto.createHash('sha256')
  hash.update(fs.readFileSync(filePath))
  return hash.digest('hex')
}

function validateLockFormat(lock) {
  if (!lock?.scrcpy?.version || !lock?.scrcpy?.url || !lock?.scrcpy?.dest) {
    throw new Error('Invalid deps.lock.json: missing scrcpy metadata')
  }
  if (!SHA256_RE.test(lock.scrcpy.sha256 || '')) {
    throw new Error(`Invalid scrcpy.sha256 format in deps.lock.json: ${lock.scrcpy.sha256}`)
  }
  if (!lock?.adb?.version || !lock?.adb?.platforms) {
    throw new Error('Invalid deps.lock.json: missing adb metadata')
  }
  for (const [plat, spec] of Object.entries(lock.adb.platforms)) {
    if (!spec.url || !Array.isArray(spec.files) || spec.files.length === 0) {
      throw new Error(`Invalid adb platform entry "${plat}" in deps.lock.json`)
    }
    if (!SHA256_RE.test(spec.sha256 || '')) {
      throw new Error(`Invalid adb.platforms["${plat}"].sha256 format in deps.lock.json`)
    }
  }
}

async function downloadTo(url, destPath) {
  fs.mkdirSync(path.dirname(destPath), { recursive: true })
  const tmpPath = `${destPath}.tmp.${process.pid}`
  const hasProxy = Boolean(process.env.HTTPS_PROXY || process.env.https_proxy || process.env.HTTP_PROXY || process.env.http_proxy)
  if (!hasProxy) {
    try {
      const res = await fetch(url, { redirect: 'follow' })
      if (!res.ok) {
        throw new Error(`HTTP ${res.status} downloading ${url}`)
      }
      const arrayBuf = await res.arrayBuffer()
      fs.writeFileSync(tmpPath, Buffer.from(arrayBuf))
      fs.renameSync(tmpPath, destPath)
      return
    } catch {
      // Fall back to curl below if native fetch fails (e.g., proxy or TLS store differences)
    }
  }
  try {
    execFileSync('curl', ['-fsSL', '--retry', '2', '-o', tmpPath, url], { stdio: 'inherit' })
    fs.renameSync(tmpPath, destPath)
  } catch (err) {
    fs.rmSync(tmpPath, { force: true })
    throw new Error(`Failed downloading ${url}: ${err.message}`)
  }
}

function verifyChecksum(filePath, expectedSha256, label, updateLock) {
  const actual = sha256File(filePath)
  if (!expectedSha256 || updateLock) {
    return actual
  }
  if (actual.toLowerCase() !== expectedSha256.toLowerCase()) {
    throw new Error(`SHA-256 mismatch for ${label}: expected ${expectedSha256}, got ${actual}`)
  }
  return actual
}

function extractZipEntry(zipPath, entryPath, outPath, executable) {
  fs.mkdirSync(path.dirname(outPath), { recursive: true })
  const tmpExtractDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pm-unzip-'))
  try {
    if (process.platform === 'win32') {
      execFileSync(
        'powershell',
        [
          '-NoProfile',
          '-Command',
          `Expand-Archive -Path '${zipPath.replace(/'/g, "''")}' -DestinationPath '${tmpExtractDir.replace(/'/g, "''")}' -Force`
        ],
        { stdio: 'inherit' }
      )
    } else {
      execFileSync('unzip', ['-qo', zipPath, entryPath, '-d', tmpExtractDir], { stdio: 'inherit' })
    }
    const extracted = path.join(tmpExtractDir, entryPath)
    if (!fs.existsSync(extracted)) {
      throw new Error(`Archive ${zipPath} did not contain expected entry ${entryPath}`)
    }
    fs.copyFileSync(extracted, outPath)
    if (executable && process.platform !== 'win32') {
      fs.chmodSync(outPath, 0o755)
    }
  } finally {
    fs.rmSync(tmpExtractDir, { recursive: true, force: true })
  }
}

function isPlatformExtractedUpToDate(platDir, adbVersion, archiveSha256, files) {
  const manifestPath = path.join(platDir, '.deps-version.json')
  if (!fs.existsSync(manifestPath)) return false
  try {
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
    if (manifest.adbVersion !== adbVersion || manifest.archiveSha256 !== archiveSha256) {
      return false
    }
    for (const f of files) {
      const abs = path.join(ROOT_DIR, f.dest)
      if (!fs.existsSync(abs)) return false
      if (manifest.files?.[f.dest] && sha256File(abs) !== manifest.files[f.dest]) {
        return false
      }
    }
    return true
  } catch {
    return false
  }
}

async function main() {
  const { platform, updateLock, dryRun } = parseArgs(process.argv.slice(2))
  const lock = JSON.parse(fs.readFileSync(LOCK_PATH, 'utf8'))
  if (!updateLock) {
    validateLockFormat(lock)
  }

  const targetPlatforms =
    platform === 'all'
      ? Object.keys(lock.adb.platforms)
      : [platform === 'current' ? resolveCurrentPlatform() : platform]

  for (const p of targetPlatforms) {
    if (!lock.adb.platforms[p]) {
      throw new Error(`Unknown target platform "${p}". Valid: ${Object.keys(lock.adb.platforms).join(', ')}`)
    }
  }

  console.log(
    `[fetch-deps] Targets: ${targetPlatforms.join(', ')} (scrcpy v${lock.scrcpy.version}, adb r${lock.adb.version})`
  )

  if (dryRun) {
    console.log(`[fetch-deps] Dry-run OK. Lock file format and checksums validated.`)
    return
  }

  let lockChanged = false

  // 1. Fetch and verify scrcpy-server.jar
  const scrcpyDest = path.join(ROOT_DIR, lock.scrcpy.dest)
  let needScrcpy = true
  if (fs.existsSync(scrcpyDest) && !updateLock) {
    try {
      verifyChecksum(scrcpyDest, lock.scrcpy.sha256, 'scrcpy-server.jar', false)
      console.log(`[fetch-deps] Cached scrcpy-server.jar verified: ${scrcpyDest}`)
      needScrcpy = false
    } catch {
      needScrcpy = true
    }
  }
  if (needScrcpy) {
    console.log(`[fetch-deps] Downloading scrcpy-server v${lock.scrcpy.version}...`)
    await downloadTo(lock.scrcpy.url, scrcpyDest)
    const digest = verifyChecksum(scrcpyDest, lock.scrcpy.sha256, 'scrcpy-server.jar', updateLock)
    if (updateLock && lock.scrcpy.sha256 !== digest) {
      lock.scrcpy.sha256 = digest
      lockChanged = true
    }
    console.log(`[fetch-deps] Verified scrcpy-server.jar (${digest.slice(0, 12)}...)`)
  }

  // 2. Fetch and extract platform-tools adb binaries per target platform (with version & digest manifest)
  const downloadedZips = new Map()
  for (const plat of targetPlatforms) {
    const spec = lock.adb.platforms[plat]
    const platDir = path.join(ROOT_DIR, 'desktop', 'resources', 'bin', plat)
    if (!updateLock && isPlatformExtractedUpToDate(platDir, lock.adb.version, spec.sha256, spec.files)) {
      console.log(`[fetch-deps] Cached adb r${lock.adb.version} verified for ${plat}`)
      continue
    }

    const zipName = path.basename(new URL(spec.url).pathname)
    const zipCachePath = path.join(CACHE_DIR, zipName)
    let archiveDigest = spec.sha256

    if (!downloadedZips.has(spec.url)) {
      let needDownload = true
      if (fs.existsSync(zipCachePath) && !updateLock) {
        try {
          archiveDigest = verifyChecksum(zipCachePath, spec.sha256, zipName, false)
          needDownload = false
        } catch {
          needDownload = true
        }
      }
      if (needDownload) {
        console.log(`[fetch-deps] Downloading ${zipName}...`)
        await downloadTo(spec.url, zipCachePath)
        archiveDigest = verifyChecksum(zipCachePath, spec.sha256, zipName, updateLock)
      }
      downloadedZips.set(spec.url, { zipCachePath, archiveDigest })
    } else {
      archiveDigest = downloadedZips.get(spec.url).archiveDigest
    }

    if (updateLock && spec.sha256 !== archiveDigest) {
      spec.sha256 = archiveDigest
      lockChanged = true
    }

    const fileHashes = {}
    for (const f of spec.files) {
      const destAbs = path.join(ROOT_DIR, f.dest)
      extractZipEntry(zipCachePath, f.entry, destAbs, f.executable)
      fileHashes[f.dest] = sha256File(destAbs)
      console.log(`[fetch-deps] Extracted ${f.dest}`)
    }
    fs.mkdirSync(platDir, { recursive: true })
    fs.writeFileSync(
      path.join(platDir, '.deps-version.json'),
      JSON.stringify({ adbVersion: lock.adb.version, archiveSha256: archiveDigest, files: fileHashes }, null, 2)
    )
  }

  if (updateLock && lockChanged) {
    fs.writeFileSync(LOCK_PATH, JSON.stringify(lock, null, 2) + '\n', 'utf8')
    console.log(`[fetch-deps] Updated ${path.relative(ROOT_DIR, LOCK_PATH)} with verified SHA-256 digests.`)
  }
}

main().catch((err) => {
  console.error(`[fetch-deps] ERROR: ${err.message}`)
  process.exit(1)
})
