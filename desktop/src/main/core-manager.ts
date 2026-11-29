import { app } from 'electron'
import { spawn, type ChildProcess } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import readline from 'node:readline'
import { SCRCPY_SERVER_VERSION } from '../shared/types'

export interface CoreReadyInfo {
  status: string
  addr: string
  port: number
  pid: number
  protocolVersion: number
  token: string
  isRestart: boolean
}

export interface CoreManagerOptions {
  getCustomAdbPath: () => string
  onReady: (info: CoreReadyInfo) => void
  onCrashed?: (attempt: number, error: string) => void
}

function resolvePlatformDir(): string {
  if (process.platform === 'darwin') {
    return process.arch === 'arm64' ? 'darwin-arm64' : 'darwin-x64'
  }
  if (process.platform === 'win32') {
    return process.arch === 'arm64' ? 'win32-arm64' : 'win32-x64'
  }
  return `${process.platform}-${process.arch}`
}

export function resolveResourcesBaseDir(): string {
  if (app.isPackaged) {
    return process.resourcesPath
  }
  return path.resolve(app.getAppPath(), 'resources')
}

export class CoreManager {
  private readonly opts: CoreManagerOptions
  private proc: ChildProcess | null = null
  private readyInfo: CoreReadyInfo | null = null
  private startingPromise: Promise<CoreReadyInfo> | null = null
  private restartTimer: NodeJS.Timeout | null = null
  private hasStartedOnce = false
  private stopping = false
  private restartAttempts = 0
  private readonly maxRestarts = 3

  constructor(opts: CoreManagerOptions) {
    this.opts = opts
  }

  getInfo(): CoreReadyInfo | null {
    return this.readyInfo
  }

  private resolveBinaryPaths(): { coreBin: string; bundledAdb: string; scrcpyJar: string } {
    const base = resolveResourcesBaseDir()
    const platDir = resolvePlatformDir()
    const isWin = process.platform === 'win32'

    let coreBin = path.join(base, 'bin', platDir, isWin ? 'phonemirror-core.exe' : 'phonemirror-core')
    let bundledAdb = path.join(base, 'bin', platDir, isWin ? 'adb.exe' : 'adb')

    // Fallback to win32-x64 on Windows on ARM when running x64 binary package.
    if (isWin && platDir === 'win32-arm64' && !fs.existsSync(coreBin)) {
      coreBin = path.join(base, 'bin', 'win32-x64', 'phonemirror-core.exe')
      bundledAdb = path.join(base, 'bin', 'win32-x64', 'adb.exe')
    }

    const scrcpyJar = path.join(base, 'scrcpy', 'scrcpy-server.jar')
    return { coreBin, bundledAdb, scrcpyJar }
  }

  async start(): Promise<CoreReadyInfo> {
    if (this.startingPromise) {
      return this.startingPromise
    }
    this.startingPromise = this.startInternal().finally(() => {
      this.startingPromise = null
    })
    return this.startingPromise
  }

  private async startInternal(): Promise<CoreReadyInfo> {
    this.stopping = false
    if (this.restartTimer) {
      clearTimeout(this.restartTimer)
      this.restartTimer = null
    }

    const { coreBin, bundledAdb, scrcpyJar } = this.resolveBinaryPaths()
    if (!fs.existsSync(coreBin)) {
      throw new Error(`Go Core binary not found at ${coreBin}. Run 'node scripts/build-core.mjs --platform=current' first.`)
    }
    if (!fs.existsSync(scrcpyJar)) {
      const hint = app.isPackaged
        ? 'Application bundle is missing scrcpy-server.jar; please reinstall PhoneMirror.'
        : `scrcpy-server.jar not found at ${scrcpyJar}. Run 'node scripts/fetch-deps.mjs --platform=current' first.`
      throw new Error(hint)
    }

    const token = crypto.randomBytes(32).toString('hex')
    const args = [
      '--listen=127.0.0.1:0',
      `--scrcpy-version=${SCRCPY_SERVER_VERSION}`,
      `--scrcpy-jar=${scrcpyJar}`
    ]
    if (fs.existsSync(bundledAdb)) {
      args.push(`--bundled-adb=${bundledAdb}`)
    }
    const customAdb = this.opts.getCustomAdbPath().trim()
    if (customAdb) {
      args.push(`--custom-adb=${customAdb}`)
    }

    const child = spawn(coreBin, args, {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: {
        ...process.env,
        PHONEMIRROR_AUTH_TOKEN: token
      },
      windowsHide: true
    })
    this.proc = child

    child.stderr?.on('data', (chunk: Buffer) => {
      if (!app.isPackaged) {
        process.stderr.write(`[core] ${chunk.toString('utf8')}`)
      }
    })

    const isRestart = this.hasStartedOnce
    const ready = await new Promise<CoreReadyInfo>((resolve, reject) => {
      const rl = readline.createInterface({ input: child.stdout! })
      let settled = false

      const cleanupChildOnFailure = (): void => {
        rl.close()
        try {
          child.stdin?.end()
          child.kill('SIGTERM')
        } catch {
          // ignore
        }
        if (this.proc === child) {
          this.proc = null
        }
      }

      const timeout = setTimeout(() => {
        if (settled) return
        settled = true
        cleanupChildOnFailure()
        reject(new Error('Timed out waiting for phonemirror-core startup handshake'))
      }, 10000)

      rl.once('line', (line) => {
        if (settled) return
        settled = true
        clearTimeout(timeout)
        rl.close()
        // Drain any accidental future stdout writes so the pipe never fills and blocks Go Core.
        child.stdout?.resume()
        try {
          const parsed = JSON.parse(line) as Omit<CoreReadyInfo, 'token' | 'isRestart'>
          if (parsed.status !== 'ready' || !parsed.port) {
            cleanupChildOnFailure()
            reject(new Error(`Unexpected phonemirror-core ready payload: ${line}`))
            return
          }
          resolve({ ...parsed, token, isRestart })
        } catch (err) {
          cleanupChildOnFailure()
          reject(new Error(`Failed parsing phonemirror-core handshake: ${(err as Error).message}`))
        }
      })

      child.once('exit', (code, signal) => {
        if (settled) return
        settled = true
        clearTimeout(timeout)
        rl.close()
        if (this.proc === child) this.proc = null
        reject(new Error(`phonemirror-core exited prematurely (code=${code}, signal=${signal})`))
      })

      child.once('error', (err) => {
        if (settled) return
        settled = true
        clearTimeout(timeout)
        cleanupChildOnFailure()
        reject(err)
      })
    })

    this.hasStartedOnce = true
    this.readyInfo = ready
    this.restartAttempts = 0
    this.opts.onReady(ready)

    child.on('exit', (code, signal) => {
      if (this.proc === child) {
        this.proc = null
      }
      if (this.stopping) return
      const reason = `phonemirror-core exited unexpectedly (code=${code}, signal=${signal})`
      this.scheduleRestart(reason)
    })

    return ready
  }

  private scheduleRestart(reason: string): void {
    if (this.stopping || this.restartAttempts >= this.maxRestarts) {
      this.opts.onCrashed?.(this.restartAttempts, reason)
      return
    }
    this.restartAttempts++
    const delayMs = 500 * Math.pow(2, this.restartAttempts - 1) // 500ms -> 1s -> 2s
    this.opts.onCrashed?.(this.restartAttempts, reason)
    if (this.restartTimer) {
      clearTimeout(this.restartTimer)
    }
    this.restartTimer = setTimeout(() => {
      this.restartTimer = null
      if (this.stopping) return
      void this.start().catch((err) => {
        this.scheduleRestart((err as Error).message)
      })
    }, delayMs)
  }

  async stop(gracefulShutdownFn?: () => Promise<void>): Promise<void> {
    this.stopping = true
    if (this.restartTimer) {
      clearTimeout(this.restartTimer)
      this.restartTimer = null
    }
    const proc = this.proc
    if (!proc) return

    try {
      if (gracefulShutdownFn) {
        await gracefulShutdownFn()
      }
    } catch {
      // proceed to stdin close / terminate
    }

    // Closing stdin signals phonemirror-core to restore phone displays and exit.
    try {
      proc.stdin?.end()
    } catch {
      // ignore
    }

    await new Promise<void>((resolve) => {
      if (proc.exitCode !== null || proc.killed) {
        resolve()
        return
      }
      const timer = setTimeout(() => {
        try {
          proc.kill('SIGTERM')
        } catch {
          // ignore
        }
        setTimeout(() => {
          try {
            proc.kill('SIGKILL')
          } catch {
            // ignore
          }
          resolve()
        }, 500)
      }, 2000)

      proc.once('exit', () => {
        clearTimeout(timer)
        resolve()
      })
    })
    this.proc = null
    this.readyInfo = null
  }
}
