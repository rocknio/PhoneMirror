/**
 * WebCodecs low-latency hardware video decoder & zero-backlog Canvas2D renderer.
 * - Uses standard W3C WebCodecs Annex-B mode (omitting `description` on VideoDecoderConfig).
 * - Caches latest configAnnexB so H.264 error recovery can self-heal by rebuilding VideoDecoder
 *   and prepending parameter sets if needed.
 * - Drops any unrendered frame immediately when a newer VideoFrame arrives (close() frees GPU memory).
 */

export interface VideoRendererCallbacks {
  onDimensionsChanged: (width: number, height: number) => void
  onHevcFallbackNeeded: () => void
  onKeyframeNeeded?: () => void
  onDecodeError?: (err: string) => void
}

export async function detectHevcHardwareSupport(): Promise<boolean> {
  if (typeof VideoDecoder === 'undefined' || !VideoDecoder.isConfigSupported) {
    return false
  }
  try {
    // Standard W3C VideoDecoderConfig (omitting `description` signifies Annex-B bitstream format)
    const res = await VideoDecoder.isConfigSupported({
      codec: 'hvc1.1.6.L120.90',
      hardwareAcceleration: 'prefer-hardware',
      optimizeForLatency: true
    })
    return Boolean(res.supported)
  } catch {
    return false
  }
}

export class VideoPipeline {
  private readonly canvas: HTMLCanvasElement
  private readonly ctx: CanvasRenderingContext2D | null
  private readonly callbacks: VideoRendererCallbacks
  private decoder: VideoDecoder | null = null
  // Short burst-smoothing FIFO queue (max 3 decoded frames): over Wi-Fi, TCP/ADB-TLS coalesces 2–5 frames into a
  // single 0ms burst after a 60–110ms radio gap; drawing 1 frame per vsync instead of dropping every burst frame
  // keeps motion smooth without adding perceptible latency (at most ~33-50ms ceiling).
  private readonly frameQueue: VideoFrame[] = []
  private readonly maxQueuedFrames = 3
  private rafId: number | null = null
  private recoverTimer: ReturnType<typeof setTimeout> | null = null
  private currentCodec: 'h264' | 'h265' = 'h264'
  private currentCodecStr = ''
  private cachedConfigAnnexB: Uint8Array | null = null
  private videoWidth = 0
  private videoHeight = 0
  private waitingForKey = true
  private recoverAttempts = 0
  private lastKeyframeReqTs = 0
  private closed = false

  constructor(canvas: HTMLCanvasElement, callbacks: VideoRendererCallbacks) {
    this.canvas = canvas
    this.ctx = canvas.getContext('2d', { alpha: false, desynchronized: true })
    this.callbacks = callbacks
  }

  getDimensions(): { width: number; height: number } {
    return { width: this.videoWidth, height: this.videoHeight }
  }

  private clearFrameQueue(): void {
    while (this.frameQueue.length > 0) {
      const f = this.frameQueue.shift()
      f?.close()
    }
  }

  resetForReconnect(): void {
    this.waitingForKey = true
    this.clearFrameQueue()
  }

  configure(
    codec: 'h264' | 'h265',
    width: number,
    height: number,
    codecString: string,
    configAnnexB?: Uint8Array
  ): void {
    if (this.closed || typeof VideoDecoder === 'undefined') return

    const dimsChanged = width > 0 && height > 0 && (width !== this.videoWidth || height !== this.videoHeight)
    const codecChanged = codec !== this.currentCodec || codecString !== this.currentCodecStr

    this.currentCodec = codec
    this.currentCodecStr = codecString
    if (configAnnexB && configAnnexB.byteLength > 0) {
      this.cachedConfigAnnexB = new Uint8Array(configAnnexB)
    }
    if (width > 0 && height > 0) {
      this.videoWidth = width
      this.videoHeight = height
      this.syncCanvasBackingSize(width, height)
    }
    if (dimsChanged) {
      this.callbacks.onDimensionsChanged(width, height)
    }

    if (!this.decoder || this.decoder.state === 'closed' || codecChanged || dimsChanged) {
      this.recoverAttempts = 0
      this.recreateDecoder(codec, codecString, width, height)
    }
  }

  private requestKeyframeDebounced(): void {
    const now = Date.now()
    if (now - this.lastKeyframeReqTs < 1000) return
    this.lastKeyframeReqTs = now
    this.callbacks.onKeyframeNeeded?.()
  }

  private scheduleH264Recovery(): void {
    if (this.closed || this.recoverTimer !== null) return
    const delayMs = Math.min(2000, 150 * Math.pow(2, Math.min(this.recoverAttempts, 4)))
    this.recoverAttempts++
    this.recoverTimer = setTimeout(() => {
      this.recoverTimer = null
      if (this.closed) return
      this.recreateDecoder(this.currentCodec, this.currentCodecStr, this.videoWidth, this.videoHeight)
      this.requestKeyframeDebounced()
    }, delayMs)
  }

  private recreateDecoder(codec: 'h264' | 'h265', codecString: string, width: number, height: number): void {
    if (this.recoverTimer !== null) {
      clearTimeout(this.recoverTimer)
      this.recoverTimer = null
    }
    if (this.decoder) {
      try {
        if (this.decoder.state !== 'closed') {
          this.decoder.close()
        }
      } catch {
        // ignore
      }
      this.decoder = null
    }

    this.waitingForKey = true
    const decoder = new VideoDecoder({
      output: (frame: VideoFrame) => {
        this.recoverAttempts = 0
        this.enqueueLatestFrame(frame)
      },
      error: (err: DOMException) => {
        if (this.currentCodec === 'h265') {
          this.callbacks.onHevcFallbackNeeded()
        } else {
          this.callbacks.onDecodeError?.(err.message)
          this.waitingForKey = true
          // Chromium closes VideoDecoder permanently on error; recreate it automatically (R1DR-001).
          this.scheduleH264Recovery()
        }
      }
    })

    // Omit `description` so WebCodecs VideoDecoder operates in standard Annex-B mode (no invalid avc/hevc encoder keys).
    const config: VideoDecoderConfig = {
      codec: codecString || (codec === 'h265' ? 'hvc1.1.6.L120.90' : 'avc1.640028'),
      codedWidth: width || undefined,
      codedHeight: height || undefined,
      hardwareAcceleration: 'prefer-hardware',
      optimizeForLatency: true
    }

    try {
      decoder.configure(config)
      this.decoder = decoder
    } catch (err) {
      try {
        if (decoder.state !== 'closed') decoder.close()
      } catch {
        // ignore
      }
      if (codec === 'h265') {
        this.callbacks.onHevcFallbackNeeded()
      } else {
        this.callbacks.onDecodeError?.((err as Error).message)
        this.scheduleH264Recovery()
      }
    }
  }

  private hasParameterSetPrefix(data: Uint8Array): boolean {
    if (data.byteLength < 5) return false
    const startOffset = data[0] === 0 && data[1] === 0 && data[2] === 1 ? 3 : data[0] === 0 && data[1] === 0 && data[2] === 0 && data[3] === 1 ? 4 : -1
    if (startOffset < 0 || startOffset >= data.byteLength) return false
    if (this.currentCodec === 'h265') {
      const nalType = (data[startOffset] >> 1) & 0x3f
      return nalType === 32 || nalType === 33
    }
    const nalType = data[startOffset] & 0x1f
    return nalType === 7
  }

  decodeFrame(isKey: boolean, ptsUs: number, annexBPayload: Uint8Array): void {
    if (this.closed || annexBPayload.byteLength === 0) return
    if (!this.decoder || this.decoder.state !== 'configured') {
      if (this.currentCodec === 'h264' && this.currentCodecStr) {
        this.scheduleH264Recovery()
      }
      return
    }
    if (this.waitingForKey) {
      if (!isKey) {
        // Delta frames arriving while decoder waits for an IDR (e.g. after lock/unlock or decode recovery) -> ask core for ResetVideo.
        this.requestKeyframeDebounced()
        return
      }
      this.waitingForKey = false
    }
    // Never drop P-frames on normal 60/120fps bursts (hardware decoders commonly buffer 4-10 frames in pipeline);
    // dropping a delta frame breaks the H.264/H.265 GOP and freezes the screen until the next IDR.
    // Output frames are already zero-backlog via enqueueLatestFrame(). Only intervene on extreme stall (>60 queued).
    if (this.decoder.decodeQueueSize > 60 && !isKey) {
      this.waitingForKey = true
      this.requestKeyframeDebounced()
      return
    }

    let payload = annexBPayload
    if (isKey && this.cachedConfigAnnexB && !this.hasParameterSetPrefix(annexBPayload)) {
      const merged = new Uint8Array(this.cachedConfigAnnexB.byteLength + annexBPayload.byteLength)
      merged.set(this.cachedConfigAnnexB, 0)
      merged.set(annexBPayload, this.cachedConfigAnnexB.byteLength)
      payload = merged
    }

    try {
      const chunk = new EncodedVideoChunk({
        type: isKey ? 'key' : 'delta',
        timestamp: ptsUs,
        data: payload
      })
      this.decoder.decode(chunk)
    } catch {
      this.waitingForKey = true
      const state: string | undefined = this.decoder?.state
      if (!this.decoder || state === 'closed') {
        if (this.currentCodec === 'h265') {
          this.callbacks.onHevcFallbackNeeded()
        } else {
          this.scheduleH264Recovery()
        }
      }
    }
  }

  private enqueueLatestFrame(frame: VideoFrame): void {
    if (this.closed) {
      frame.close()
      return
    }
    const fw = frame.displayWidth
    const fh = frame.displayHeight
    if (fw > 0 && fh > 0 && (fw !== this.videoWidth || fh !== this.videoHeight)) {
      this.videoWidth = fw
      this.videoHeight = fh
      this.syncCanvasBackingSize(fw, fh)
      this.callbacks.onDimensionsChanged(fw, fh)
    }

    // Keep a bounded FIFO (max 3 frames) so frames arriving in a Wi-Fi TCP burst play out smoothly across
    // consecutive vsyncs rather than skipping 3-4 frames at once, while capping worst-case display lag <= ~50ms.
    while (this.frameQueue.length >= this.maxQueuedFrames) {
      const stale = this.frameQueue.shift()
      stale?.close()
    }
    this.frameQueue.push(frame)

    if (this.rafId === null) {
      this.scheduleNextRender()
    }
  }

  private scheduleNextRender(): void {
    this.rafId = requestAnimationFrame(() => {
      this.rafId = null
      this.renderNextFrame()
    })
  }

  private syncCanvasBackingSize(width: number, height: number): void {
    if (this.canvas.width !== width || this.canvas.height !== height) {
      this.canvas.width = width
      this.canvas.height = height
    }
  }

  private renderNextFrame(): void {
    const frame = this.frameQueue.shift()
    if (!frame) return
    try {
      if (this.ctx && !this.closed) {
        this.ctx.drawImage(frame, 0, 0, this.canvas.width, this.canvas.height)
      }
    } finally {
      frame.close()
    }
    if (this.frameQueue.length > 0 && !this.closed && this.rafId === null) {
      this.scheduleNextRender()
    }
  }

  dispose(): void {
    this.closed = true
    if (this.recoverTimer !== null) {
      clearTimeout(this.recoverTimer)
      this.recoverTimer = null
    }
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId)
      this.rafId = null
    }
    this.clearFrameQueue()
    if (this.decoder) {
      try {
        if (this.decoder.state !== 'closed') {
          this.decoder.close()
        }
      } catch {
        // ignore
      }
      this.decoder = null
    }
  }
}
