/**
 * Pure stereo Float32 PCM ring buffer with low-latency jitter management.
 * Target watermark: ~40ms; high watermark: ~80ms (drops oldest samples cleanly to prevent latency drift);
 * capacity: ~100ms at 48kHz stereo.
 */
export class PCMRingBuffer {
  readonly capacityFrames: number
  readonly targetFrames: number
  readonly highWatermarkFrames: number
  private readonly left: Float32Array
  private readonly right: Float32Array
  private readPos = 0
  private writePos = 0
  private count = 0
  private primed = false
  private lastLeft = 0
  private lastRight = 0

  constructor(sampleRate = 48000, capacityMs = 100, targetMs = 40, highWatermarkMs = 80) {
    this.capacityFrames = Math.max(512, Math.round((sampleRate * capacityMs) / 1000))
    this.targetFrames = Math.round((sampleRate * targetMs) / 1000)
    this.highWatermarkFrames = Math.round((sampleRate * highWatermarkMs) / 1000)
    this.left = new Float32Array(this.capacityFrames)
    this.right = new Float32Array(this.capacityFrames)
  }

  get availableFrames(): number {
    return this.count
  }

  push(leftIn: Float32Array, rightIn: Float32Array): number {
    const n = Math.min(leftIn.length, rightIn.length)
    let dropped = 0

    // If buffer exceeds high watermark after incoming chunk, drop oldest samples down to target watermark.
    if (this.count + n > this.highWatermarkFrames) {
      const targetAfter = Math.max(0, this.targetFrames - n)
      const toDrop = Math.max(0, this.count - targetAfter)
      if (toDrop > 0) {
        this.readPos = (this.readPos + toDrop) % this.capacityFrames
        this.count -= toDrop
        dropped += toDrop
      }
    }

    for (let i = 0; i < n; i++) {
      if (this.count >= this.capacityFrames) {
        this.readPos = (this.readPos + 1) % this.capacityFrames
        this.count--
        dropped++
      }
      this.left[this.writePos] = leftIn[i]
      this.right[this.writePos] = rightIn[i]
      this.writePos = (this.writePos + 1) % this.capacityFrames
      this.count++
    }

    if (!this.primed && this.count >= this.targetFrames) {
      this.primed = true
    }
    return dropped
  }

  pull(leftOut: Float32Array, rightOut: Float32Array): number {
    const n = Math.min(leftOut.length, rightOut.length)
    if (!this.primed) {
      leftOut.fill(0)
      rightOut.fill(0)
      return 0
    }

    if (this.count === 0) {
      // Underrun: smoothly fade last sample to zero to avoid audible clicks/pops, then re-prime.
      for (let i = 0; i < n; i++) {
        this.lastLeft *= 0.85
        this.lastRight *= 0.85
        leftOut[i] = this.lastLeft
        rightOut[i] = this.lastRight
      }
      this.primed = false
      return 0
    }

    const toRead = Math.min(n, this.count)
    for (let i = 0; i < toRead; i++) {
      const l = this.left[this.readPos]
      const r = this.right[this.readPos]
      leftOut[i] = l
      rightOut[i] = r
      this.lastLeft = l
      this.lastRight = r
      this.readPos = (this.readPos + 1) % this.capacityFrames
    }
    this.count -= toRead

    // Smooth fade out for partial tail on underrun
    for (let i = toRead; i < n; i++) {
      this.lastLeft *= 0.85
      this.lastRight *= 0.85
      leftOut[i] = this.lastLeft
      rightOut[i] = this.lastRight
    }
    if (toRead < n) {
      this.primed = false
    }
    return toRead
  }

  reset(): void {
    this.readPos = 0
    this.writePos = 0
    this.count = 0
    this.primed = false
    this.lastLeft = 0
    this.lastRight = 0
  }
}
