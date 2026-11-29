// Self-contained AudioWorkletProcessor script loaded via Blob URL for zero-config Electron bundling.
// Implements the same ~40ms target / 80ms high-watermark / 100ms capacity stereo PCM jitter buffer.

export const PCM_WORKLET_PROCESSOR_NAME = 'phonemirror-pcm-processor'

export const PCM_WORKLET_SOURCE = `
class PhoneMirrorPCMProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    const sr = sampleRate || 48000;
    this.cap = Math.max(512, Math.round(sr * 0.10));
    this.target = Math.round(sr * 0.04);
    this.high = Math.round(sr * 0.08);
    this.left = new Float32Array(this.cap);
    this.right = new Float32Array(this.cap);
    this.readPos = 0;
    this.writePos = 0;
    this.count = 0;
    this.primed = false;
    this.lastL = 0;
    this.lastR = 0;

    this.port.onmessage = (event) => {
      const msg = event.data;
      if (!msg) return;
      if (msg.type === 'reset') {
        this.readPos = 0;
        this.writePos = 0;
        this.count = 0;
        this.primed = false;
        this.lastL = 0;
        this.lastR = 0;
        return;
      }
      if (msg.type === 'pcm' && msg.left && msg.right) {
        const lIn = msg.left;
        const rIn = msg.right;
        const n = Math.min(lIn.length, rIn.length);
        if (this.count + n > this.high) {
          const keep = Math.max(0, this.target - n);
          const drop = Math.max(0, this.count - keep);
          if (drop > 0) {
            this.readPos = (this.readPos + drop) % this.cap;
            this.count -= drop;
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

    if (this.count === 0) {
      for (let i = 0; i < n; i++) {
        this.lastL *= 0.85;
        this.lastR *= 0.85;
        outL[i] = this.lastL;
        if (outR !== outL) outR[i] = this.lastR;
      }
      this.primed = false;
      return true;
    }

    const toRead = Math.min(n, this.count);
    for (let i = 0; i < toRead; i++) {
      const l = this.left[this.readPos];
      const r = this.right[this.readPos];
      outL[i] = l;
      if (outR !== outL) outR[i] = r;
      this.lastL = l;
      this.lastR = r;
      this.readPos = (this.readPos + 1) % this.cap;
    }
    this.count -= toRead;

    if (toRead < n) {
      for (let i = toRead; i < n; i++) {
        this.lastL *= 0.85;
        this.lastR *= 0.85;
        outL[i] = this.lastL;
        if (outR !== outL) outR[i] = this.lastR;
      }
      this.primed = false;
    }
    return true;
  }
}

registerProcessor('${PCM_WORKLET_PROCESSOR_NAME}', PhoneMirrorPCMProcessor);
`
