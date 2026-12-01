// Self-contained AudioWorkletProcessor script loaded via data: URL for zero-config Electron bundling.
// Implements an adaptive rate-skewed (±0.5% linear resampling) stereo PCM jitter buffer inspired by
// modern real-time audio engines: absorbs 60-120ms Wi-Fi bursts smoothly without hard-dropping frames or clicking.

export const PCM_WORKLET_PROCESSOR_NAME = 'phonemirror-pcm-processor'

export const PCM_WORKLET_SOURCE = `
class PhoneMirrorPCMProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    const sr = sampleRate || 48000;
    // 200ms ring capacity; dynamic target starts at 60ms (grows gently up to 100ms on underruns, decays back after 30s calm)
    this.sr = sr;
    this.cap = Math.max(1024, Math.round(sr * 0.22));
    this.minTarget = Math.round(sr * 0.055);
    this.maxTarget = Math.round(sr * 0.105);
    this.target = Math.round(sr * 0.060);
    this.high = Math.round(sr * 0.150);
    this.left = new Float32Array(this.cap);
    this.right = new Float32Array(this.cap);
    this.readPos = 0;
    this.writePos = 0;
    this.count = 0;
    this.frac = 0; // fractional read phase [0, 1) for ±0.5% linear interpolation rate-skewing
    this.primed = false;
    this.lastL = 0;
    this.lastR = 0;
    this.calmFrames = 0;

    this.port.onmessage = (event) => {
      const msg = event.data;
      if (!msg) return;
      if (msg.type === 'reset') {
        this.readPos = 0;
        this.writePos = 0;
        this.count = 0;
        this.frac = 0;
        this.primed = false;
        this.lastL = 0;
        this.lastR = 0;
        this.target = Math.round(this.sr * 0.060);
        this.calmFrames = 0;
        return;
      }
      if (msg.type === 'pcm' && msg.left && msg.right) {
        const lIn = msg.left;
        const rIn = msg.right;
        const n = Math.min(lIn.length, rIn.length);
        // Emergency hard-trim only if extreme burst exceeds high watermark (150ms)
        if (this.count + n > this.high) {
          const keep = Math.max(0, this.target - n);
          const drop = Math.max(0, this.count - keep);
          if (drop > 0) {
            this.readPos = (this.readPos + drop) % this.cap;
            this.count -= drop;
            this.frac = 0;
          }
        }
        for (let i = 0; i < n; i++) {
          if (this.count >= this.cap) {
            this.readPos = (this.readPos + 1) % this.cap;
            this.count--;
          }
          this.left[this.writePos] = lIn[i];
          this.right[this.writePos] = rIn[i];
          this.writePos = (this.writePos + 1) % this.cap;
          this.count++;
        }
        if (!this.primed && this.count >= this.target) {
          this.primed = true;
        }
      }
    };
  }

  process(_inputs, outputs) {
    const out = outputs[0];
    if (!out || out.length === 0) return true;
    const outL = out[0];
    const outR = out[1] || out[0];
    const n = outL.length;

    if (!this.primed) {
      outL.fill(0);
      if (outR !== outL) outR.fill(0);
      return true;
    }

    if (this.count < 2) {
      for (let i = 0; i < n; i++) {
        this.lastL *= 0.85;
        this.lastR *= 0.85;
        outL[i] = this.lastL;
        if (outR !== outL) outR[i] = this.lastR;
      }
      this.primed = false;
      this.frac = 0;
      this.calmFrames = 0;
      // Adaptive underrun margin growth (+10ms up to 105ms ceiling)
      this.target = Math.min(this.maxTarget, this.target + Math.round(this.sr * 0.010));
      return true;
    }

    // Proportional rate-skewing clamped to ±0.5% (imperceptible pitch shift, smoothly drains bursts or pads dips)
    const err = this.count - this.target;
    const deadband = Math.round(this.sr * 0.008); // ±8ms neutral zone -> exact 1.0x playback
    let step = 1.0;
    if (err > deadband) {
      const ratio = Math.min(1, (err - deadband) / (this.sr * 0.05));
      step = 1.0 + 0.005 * ratio;
    } else if (err < -deadband) {
      const ratio = Math.min(1, (-err - deadband) / (this.sr * 0.04));
      step = 1.0 - 0.005 * ratio;
    }

    let produced = 0;
    for (let i = 0; i < n; i++) {
      if (this.count < 2) break;
      const idx0 = this.readPos;
      const idx1 = (idx0 + 1) % this.cap;
      const f = this.frac;
      const l = this.left[idx0] + (this.left[idx1] - this.left[idx0]) * f;
      const r = this.right[idx0] + (this.right[idx1] - this.right[idx0]) * f;
      outL[i] = l;
      if (outR !== outL) outR[i] = r;
      this.lastL = l;
      this.lastR = r;
      produced++;

      this.frac += step;
      const adv = Math.floor(this.frac);
      if (adv > 0) {
        this.frac -= adv;
        const actualAdv = Math.min(adv, this.count - 1);
        this.readPos = (this.readPos + actualAdv) % this.cap;
        this.count -= actualAdv;
      }
    }

    if (produced < n) {
      for (let i = produced; i < n; i++) {
        this.lastL *= 0.85;
        this.lastR *= 0.85;
        outL[i] = this.lastL;
        if (outR !== outL) outR[i] = this.lastR;
      }
      this.primed = false;
      this.frac = 0;
      this.calmFrames = 0;
      this.target = Math.min(this.maxTarget, this.target + Math.round(this.sr * 0.010));
    } else {
      // After 30 seconds of zero underruns, gently decay target margin back toward 55ms minimum latency
      this.calmFrames += n;
      if (this.calmFrames >= this.sr * 30) {
        this.calmFrames = 0;
        if (this.target > this.minTarget) {
          this.target = Math.max(this.minTarget, this.target - Math.round(this.sr * 0.005));
        }
      }
    }
    return true;
  }
}

registerProcessor('${PCM_WORKLET_PROCESSOR_NAME}', PhoneMirrorPCMProcessor);
`
