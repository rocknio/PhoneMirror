import WebSocket from 'ws'
import type {
  APIEnvelope,
  ControlEvent,
  CreateSessionResponse,
  DaemonStatus,
  Device,
  DeviceEncoder,
  InstalledApp,
  MdnsDevice,
  MediaItem,
  QRPairSession,
  RemoteFileEntry,
  SessionConfigRequest,
  SessionPatch,
  SessionSummary,
  TransferTask
} from '../shared/types'

export class CoreAPIError extends Error {
  readonly code: string
  readonly details?: Record<string, unknown>
  readonly status: number

  constructor(code: string, message: string, status: number, details?: Record<string, unknown>) {
    super(message)
    this.name = 'CoreAPIError'
    this.code = code
    this.status = status
    this.details = details
  }
}

export function safelyCloseWebSocket(ws: WebSocket | null): void {
  if (!ws) return
  ws.removeAllListeners()
  // Always keep a no-op error listener so closing/terminating a CONNECTING ws cannot crash Node with unhandled 'error'.
  ws.on('error', () => {})
  try {
    if (ws.readyState === WebSocket.CONNECTING) {
      ws.terminate()
    } else if (ws.readyState === WebSocket.OPEN) {
      ws.close()
    }
  } catch {
    // ignore
  }
}

export class CoreClient {
  private baseUrl = ''
  private token = ''
  private ws: WebSocket | null = null
  private eventListeners = new Set<(evt: ControlEvent) => void>()
  private reconnectTimer: NodeJS.Timeout | null = null
  private closed = false

  configure(addr: string, token: string): void {
    this.baseUrl = `http://${addr}`
    this.token = token
    this.closed = false
    this.connectControlWS()
  }

  getStreamWsUrl(wsPath: string): string {
    const wsBase = this.baseUrl.replace(/^http:/, 'ws:')
    const sep = wsPath.includes('?') ? '&' : '?'
    return `${wsBase}${wsPath}${sep}token=${encodeURIComponent(this.token)}`
  }

  onControlEvent(listener: (evt: ControlEvent) => void): () => void {
    this.eventListeners.add(listener)
    return () => {
      this.eventListeners.delete(listener)
    }
  }

  private connectControlWS(): void {
    if (this.closed || !this.baseUrl || !this.token) return
    if (this.ws) {
      const prev = this.ws
      this.ws = null
      safelyCloseWebSocket(prev)
    }
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer)
      this.reconnectTimer = null
    }

    const wsUrl = `${this.baseUrl.replace(/^http:/, 'ws:')}/ws/control?token=${encodeURIComponent(this.token)}`
    const ws = new WebSocket(wsUrl)
    this.ws = ws

    ws.on('message', (data) => {
      try {
        const evt = JSON.parse(data.toString('utf8')) as ControlEvent
        for (const fn of this.eventListeners) {
          fn(evt)
        }
      } catch {
        // ignore malformed control event
      }
    })

    ws.on('close', () => {
      if (this.closed || this.ws !== ws) return
      this.reconnectTimer = setTimeout(() => this.connectControlWS(), 800)
    })

    ws.on('error', () => {
      // handled by close reconnect
    })
  }

  close(): void {
    this.closed = true
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer)
      this.reconnectTimer = null
    }
    const prev = this.ws
    this.ws = null
    safelyCloseWebSocket(prev)
  }

  private async requestJSON<T>(method: string, reqPath: string, body?: unknown, timeoutMs = 15000): Promise<T> {
    if (!this.baseUrl || !this.token) {
      throw new CoreAPIError('ERR_CORE_NOT_READY', 'Go Core service is not running', 503)
    }
    const ctrl = new AbortController()
    const timer = setTimeout(() => ctrl.abort(), timeoutMs)
    try {
      const res = await fetch(`${this.baseUrl}${reqPath}`, {
        method,
        signal: ctrl.signal,
        headers: {
          Authorization: `Bearer ${this.token}`,
          ...(body !== undefined ? { 'Content-Type': 'application/json' } : {})
        },
        body: body !== undefined ? JSON.stringify(body) : undefined
      })
      const rawText = await res.text()
      let json: APIEnvelope<T> | null = null
      try {
        json = JSON.parse(rawText) as APIEnvelope<T>
      } catch {
        json = null
      }
      if (!res.ok || !json || !json.ok) {
        const err = json?.error
        const fallbackMsg = rawText.trim() || `HTTP ${res.status}`
        throw new CoreAPIError(
          err?.code ?? 'ERR_INTERNAL',
          err?.message ?? fallbackMsg,
          res.status,
          err?.details
        )
      }
      return json.data as T
    } finally {
      clearTimeout(timer)
    }
  }

  async health(): Promise<{ version: string; protocolVersion: number; adbConnected: boolean; adbSource: string; adbVersion: number; adbPort: number }> {
    return this.requestJSON('GET', '/api/v1/health')
  }

  async shutdown(): Promise<void> {
    try {
      await this.requestJSON('POST', '/api/v1/shutdown', undefined, 2500)
    } catch {
      // ignore if already closing
    }
  }

  async getAdbStatus(): Promise<DaemonStatus> {
    return this.requestJSON('GET', '/api/v1/adb/status')
  }

  async setAdbConfig(customPath: string): Promise<DaemonStatus> {
    return this.requestJSON('POST', '/api/v1/adb/config', { customPath })
  }

  async getDevices(): Promise<{ connected: Device[]; discovered: MdnsDevice[] }> {
    const res = await this.requestJSON<{ connected: Device[] | null; discovered: MdnsDevice[] | null }>(
      'GET',
      '/api/v1/devices'
    )
    return {
      connected: res.connected ?? [],
      discovered: res.discovered ?? []
    }
  }

  async enableWireless(serial: string): Promise<{ ip: string; port: number; wirelessSerial: string }> {
    return this.requestJSON('POST', `/api/v1/devices/${encodeURIComponent(serial)}/wireless/enable`, undefined, 20000)
  }

  async connectWireless(address: string): Promise<{ serial: string }> {
    return this.requestJSON('POST', '/api/v1/wireless/connect', { address }, 15000)
  }

  async disconnectWireless(address: string): Promise<{ disconnected: boolean }> {
    return this.requestJSON('POST', '/api/v1/wireless/disconnect', { address })
  }

  async pairWireless(pairAddress: string, code: string, connectAddress?: string): Promise<{ address: string }> {
    return this.requestJSON('POST', '/api/v1/wireless/pair', { pairAddress, code, connectAddress }, 20000)
  }

  async startQRPair(): Promise<QRPairSession> {
    return this.requestJSON('POST', '/api/v1/wireless/qr-pair')
  }

  async getQRPairStatus(id: string): Promise<QRPairSession> {
    return this.requestJSON('GET', `/api/v1/wireless/qr-pair/${encodeURIComponent(id)}`)
  }

  async cancelQRPair(id: string): Promise<void> {
    await this.requestJSON('DELETE', `/api/v1/wireless/qr-pair/${encodeURIComponent(id)}`)
  }

  async createSession(cfg: SessionConfigRequest): Promise<CreateSessionResponse> {
    return this.requestJSON('POST', '/api/v1/sessions', cfg, 20000)
  }

  async listSessions(): Promise<SessionSummary[]> {
    const list = await this.requestJSON<SessionSummary[] | null>('GET', '/api/v1/sessions')
    return list ?? []
  }

  async patchSession(sessionId: string, patch: SessionPatch): Promise<SessionSummary> {
    return this.requestJSON('PATCH', `/api/v1/sessions/${encodeURIComponent(sessionId)}`, patch)
  }

  async reconnectSession(sessionId: string): Promise<SessionSummary> {
    return this.requestJSON('POST', `/api/v1/sessions/${encodeURIComponent(sessionId)}/reconnect`)
  }

  async deleteSession(sessionId: string): Promise<void> {
    await this.requestJSON('DELETE', `/api/v1/sessions/${encodeURIComponent(sessionId)}`)
  }

  async pushFiles(serial: string, paths: string[], targetDir: string): Promise<{ taskId: string; task: TransferTask }> {
    return this.requestJSON('POST', `/api/v1/devices/${encodeURIComponent(serial)}/push`, { paths, targetDir })
  }

  async listDeviceFiles(serial: string, remotePath: string): Promise<{ path: string; entries: RemoteFileEntry[] }> {
    const res = await this.requestJSON<{ path: string; entries: RemoteFileEntry[] | null }>(
      'GET',
      `/api/v1/devices/${encodeURIComponent(serial)}/files?path=${encodeURIComponent(remotePath)}`
    )
    return {
      path: res.path,
      entries: res.entries ?? []
    }
  }

  async makeDeviceDir(serial: string, remotePath: string): Promise<void> {
    await this.requestJSON('POST', `/api/v1/devices/${encodeURIComponent(serial)}/files/mkdir`, {
      path: remotePath
    })
  }

  async deleteDeviceFiles(serial: string, paths: string[]): Promise<void> {
    await this.requestJSON('POST', `/api/v1/devices/${encodeURIComponent(serial)}/files/delete`, {
      paths
    })
  }

  async listDeviceMedia(serial: string): Promise<MediaItem[]> {
    const res = await this.requestJSON<{
      items: Array<Omit<MediaItem, 'thumbUrl' | 'contentUrl'>> | null
    }>('GET', `/api/v1/devices/${encodeURIComponent(serial)}/media`, undefined, 30000)
    const raw = res.items ?? []
    const base = `${this.baseUrl}/api/v1/devices/${encodeURIComponent(serial)}/media/content`
    const tok = encodeURIComponent(this.token)
    return raw.map((item) => {
      const qs = `path=${encodeURIComponent(item.path)}&mtime=${item.mtimeUnix}&size=${item.size}&token=${tok}`
      let thumbUrl = ''
      if (item.kind === 'image') {
        thumbUrl = `${base}?${qs}&thumb=1`
      } else if (item.thumbPath) {
        const tqs = `path=${encodeURIComponent(item.thumbPath)}&mtime=${item.mtimeUnix}&size=0&token=${tok}`
        thumbUrl = `${base}?${tqs}`
      }
      return {
        ...item,
        thumbUrl,
        contentUrl: `${base}?${qs}`
      }
    })
  }

  async listDeviceApps(serial: string): Promise<InstalledApp[]> {
    const res = await this.requestJSON<{ apps: InstalledApp[] | null }>(
      'GET',
      `/api/v1/devices/${encodeURIComponent(serial)}/apps`,
      undefined,
      25000
    )
    return res.apps ?? []
  }

  async listDeviceEncoders(serial: string): Promise<DeviceEncoder[]> {
    const res = await this.requestJSON<{ encoders: DeviceEncoder[] | null }>(
      'GET',
      `/api/v1/devices/${encodeURIComponent(serial)}/encoders`,
      undefined,
      20000
    )
    return res.encoders ?? []
  }

  async pullFiles(
    serial: string,
    remotePaths: string[],
    localTargetDir: string
  ): Promise<{ taskId: string; task: TransferTask }> {
    return this.requestJSON('POST', `/api/v1/devices/${encodeURIComponent(serial)}/pull`, {
      remotePaths,
      localTargetDir
    })
  }

  async installAPK(serial: string, apkPath: string): Promise<{ taskId: string; task: TransferTask }> {
    return this.requestJSON('POST', `/api/v1/devices/${encodeURIComponent(serial)}/install-apk`, { apkPath })
  }

  async cancelTransfer(taskId: string): Promise<void> {
    await this.requestJSON('DELETE', `/api/v1/transfers/${encodeURIComponent(taskId)}`)
  }

  async captureScreenshot(serial: string, timeoutMs = 15000): Promise<Buffer> {
    if (!this.baseUrl || !this.token) {
      throw new CoreAPIError('ERR_CORE_NOT_READY', 'Go Core service is not running', 503)
    }
    const ctrl = new AbortController()
    const timer = setTimeout(() => ctrl.abort(), timeoutMs)
    try {
      const res = await fetch(`${this.baseUrl}/api/v1/devices/${encodeURIComponent(serial)}/screenshot`, {
        method: 'GET',
        signal: ctrl.signal,
        headers: { Authorization: `Bearer ${this.token}` }
      })
      if (!res.ok) {
        const raw = await res.text()
        let msg = raw.trim() || `Screenshot HTTP ${res.status}`
        try {
          const errEnv = JSON.parse(raw) as APIEnvelope<unknown>
          if (errEnv.error?.message) msg = errEnv.error.message
        } catch {
          // ignore
        }
        throw new CoreAPIError('ERR_SCREENSHOT_FAILED', msg, res.status)
      }
      const ab = await res.arrayBuffer()
      return Buffer.from(ab)
    } finally {
      clearTimeout(timer)
    }
  }

  async pushHostClipboard(text: string, hash: string, targetSessionId?: string, force = false): Promise<void> {
    await this.requestJSON('POST', '/api/v1/clipboard/host-update', {
      text,
      hash,
      ...(targetSessionId ? { targetSessionId } : {}),
      ...(force ? { force: true } : {})
    })
  }
}
