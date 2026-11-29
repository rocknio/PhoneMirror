import { PCM_WORKLET_PROCESSOR_NAME, PCM_WORKLET_SOURCE } from './pcm-worklet'

export interface EffectiveAudioState {
  windowMuted: boolean
  windowVolume: number
  muteUnfocusedAudio: boolean
  windowFocused: boolean
}

export function computeEffectiveGain(state: EffectiveAudioState): number {
  if (state.windowMuted || (state.muteUnfocusedAudio && !state.windowFocused)) {
    return 0
  }
  return Math.max(0, Math.min(1, state.windowVolume))
}

function encodeWorkletDataUrl(source: string): string {
  const bytes = new TextEncoder().encode(source)
  let binary = ''
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i])
  }
  return `data:application/javascript;base64,${btoa(binary)}`
}

export class OpusAudioPlayer {
  private ctx: AudioContext | null = null
  private workletNode: AudioWorkletNode | null = null
  private gainNode: GainNode | null = null
  private decoder: AudioDecoder | null = null
  private workletUrl: string | null = null
  private initPromise: Promise<void> | null = null
  private recoverTimer: ReturnType<typeof setTimeout> | null = null
  private sampleRate = 48000
  private channels = 2
  private recoverAttempts = 0
  private audioState: EffectiveAudioState = {
    windowMuted: false,
    windowVolume: 1.0,
    muteUnfocusedAudio: false,
    windowFocused: true
  }
  private configured = false
  private closed = false

  async configure(sampleRate = 48000, channels = 2): Promise<void> {
    if (this.closed) return
    const paramsChanged = sampleRate !== this.sampleRate || channels !== this.channels
    this.sampleRate = sampleRate
    this.channels = channels

    if (this.configured && !paramsChanged) {
      if (!this.decoder || this.decoder.state === 'closed') {
        this.recreateDecoder()
      }
      return
    }
    if (this.configured && paramsChanged) {
      this.recreateDecoder()
      return
    }
    if (this.initPromise) {
      await this.initPromise
      return
    }
    this.initPromise = this.initInternal(sampleRate, channels).catch((err) => {
      // Never lock initPromise on failure so subsequent audio config / reconnect can recover (R1DR-003).
      this.initPromise = null
      throw err
    })
    try {
      await this.initPromise
    } catch {
      // Handled gracefully; mirror continues video-only until next retry
    }
  }

  private async loadWorkletModule(ctx: AudioContext): Promise<void> {
    // Prefer data: URL which works reliably under Electron production file:// opaque origins (R1DR-003),
    // falling back to Blob URL if needed.
    const dataUrl = encodeWorkletDataUrl(PCM_WORKLET_SOURCE)
    try {
      await ctx.audioWorklet.addModule(dataUrl)
      return
    } catch {
      const blob = new Blob([PCM_WORKLET_SOURCE], { type: 'application/javascript' })
      this.workletUrl = URL.createObjectURL(blob)
      await ctx.audioWorklet.addModule(this.workletUrl)
    }
  }

  private async initInternal(sampleRate: number, channels: number): Promise<void> {
    if (typeof AudioContext === 'undefined' || typeof AudioDecoder === 'undefined') {
      return
    }
    const ctx = new AudioContext({ sampleRate, latencyHint: 'interactive' })
    this.ctx = ctx

    try {
      await this.loadWorkletModule(ctx)

      // Guard against dispose() occurring while addModule() was awaiting (R1DR-003).
      if (this.closed) {
        await ctx.close().catch(() => {})
        this.ctx = null
        return
      }

      const worklet = new AudioWorkletNode(ctx, PCM_WORKLET_PROCESSOR_NAME, {
        numberOfInputs: 0,
        numberOfOutputs: 1,
        outputChannelCount: [2]
      })
      const gain = ctx.createGain()
      gain.gain.value = computeEffectiveGain(this.audioState)

      worklet.connect(gain)
      gain.connect(ctx.destination)
      this.workletNode = worklet
      this.gainNode = gain

      this.sampleRate = sampleRate
      this.channels = channels
      this.recreateDecoder()
      this.configured = true
      if (ctx.state === 'suspended') {
        void ctx.resume().catch(() => {})
      }
    } catch (err) {
      this.cleanupContextOnly()
      throw err
    }
  }

  private recreateDecoder(): void {
    if (this.closed || typeof AudioDecoder === 'undefined') return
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

    const decoder = new AudioDecoder({
      output: (audioData: AudioData) => {
        this.recoverAttempts = 0
        this.handleDecodedAudio(audioData)
      },
      error: () => {
        // Chromium closes AudioDecoder permanently on error; schedule automatic rebuild (R1DR-007).
        this.scheduleDecoderRecovery()
      }
    })
    try {
      decoder.configure({
        codec: 'opus',
        sampleRate: this.sampleRate,
        numberOfChannels: this.channels
      })
      this.decoder = decoder
    } catch {
      try {
        if (decoder.state !== 'closed') decoder.close()
      } catch {
        // ignore
      }
      this.scheduleDecoderRecovery()
    }
  }

  private scheduleDecoderRecovery(): void {
    if (this.closed || this.recoverTimer !== null) return
    const delayMs = Math.min(2000, 120 * Math.pow(2, Math.min(this.recoverAttempts, 4)))
    this.recoverAttempts++
    this.recoverTimer = setTimeout(() => {
      this.recoverTimer = null
      if (!this.closed && this.configured) {
        this.recreateDecoder()
      }
    }, delayMs)
  }

  private handleDecodedAudio(audioData: AudioData): void {
    try {
      if (!this.workletNode || this.closed) return
      const frames = audioData.numberOfFrames
      const ch = audioData.numberOfChannels
      const left = new Float32Array(frames)
      const right = new Float32Array(frames)

      if (audioData.format?.includes('planar')) {
        audioData.copyTo(left, { planeIndex: 0, format: 'f32-planar' })
        if (ch >= 2) {
          audioData.copyTo(right, { planeIndex: 1, format: 'f32-planar' })
        } else {
          right.set(left)
        }
      } else {
        const interleaved = new Float32Array(frames * ch)
        audioData.copyTo(interleaved, { planeIndex: 0, format: 'f32' })
        for (let i = 0; i < frames; i++) {
          left[i] = interleaved[i * ch]
          right[i] = ch >= 2 ? interleaved[i * ch + 1] : interleaved[i * ch]
        }
      }

      this.workletNode.port.postMessage({ type: 'pcm', left, right }, [left.buffer, right.buffer])
    } finally {
      audioData.close()
    }
  }

  decodePacket(ptsUs: number, opusData: Uint8Array): void {
    if (!this.configured || this.closed || opusData.byteLength === 0) return
    if (!this.decoder || this.decoder.state !== 'configured') {
      this.scheduleDecoderRecovery()
      return
    }
    if (this.ctx && this.ctx.state === 'suspended') {
      void this.ctx.resume().catch(() => {})
    }
    try {
      const chunk = new EncodedAudioChunk({
        type: 'key',
        timestamp: ptsUs,
        data: opusData
      })
      this.decoder.decode(chunk)
    } catch {
      const state: string | undefined = this.decoder?.state
      if (!this.decoder || state === 'closed') {
        this.scheduleDecoderRecovery()
      }
    }
  }

  resume(): void {
    if (this.ctx && this.ctx.state === 'suspended') {
      void this.ctx.resume().catch(() => {})
    }
  }

  updateAudioState(patch: Partial<EffectiveAudioState>): void {
    this.audioState = { ...this.audioState, ...patch }
    this.applyGainRamp()
  }

  private applyGainRamp(): void {
    if (!this.gainNode || !this.ctx) return
    const target = computeEffectiveGain(this.audioState)
    const now = this.ctx.currentTime
    this.gainNode.gain.cancelScheduledValues(now)
    this.gainNode.gain.setValueAtTime(this.gainNode.gain.value, now)
    // 15ms linear ramp prevents audible clicks when switching focus or toggling mute.
    this.gainNode.gain.linearRampToValueAtTime(target, now + 0.015)
  }

  resetBuffer(): void {
    this.workletNode?.port.postMessage({ type: 'reset' })
  }

  private cleanupContextOnly(): void {
    try {
      this.workletNode?.disconnect()
      this.gainNode?.disconnect()
      void this.ctx?.close()
    } catch {
      // ignore
    }
    if (this.workletUrl) {
      URL.revokeObjectURL(this.workletUrl)
      this.workletUrl = null
    }
    this.workletNode = null
    this.gainNode = null
    this.ctx = null
  }

  dispose(): void {
    this.closed = true
    this.configured = false
    this.initPromise = null
    if (this.recoverTimer !== null) {
      clearTimeout(this.recoverTimer)
      this.recoverTimer = null
    }
    try {
      if (this.decoder && this.decoder.state !== 'closed') {
        this.decoder.close()
      }
    } catch {
      // ignore
    }
    this.decoder = null
    this.cleanupContextOnly()
  }
}
