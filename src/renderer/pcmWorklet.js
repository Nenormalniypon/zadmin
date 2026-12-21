// Plays raw PCM that comes from the main process (48 kHz stereo float, interleaved) into the audio
// graph, so it can become a MediaStreamTrack: the computer sound without Z Admin's own sound
// (main/sysAudio.js). A small jitter buffer: starts after ~40 ms, and when more than ~200 ms piled
// up (the window was busy) it skips ahead, so the delay doesn't grow.

const RATE = 48000;
const START = RATE * 2 * 0.04;
const TOO_MUCH = RATE * 2 * 0.2;
const KEEP = RATE * 2 * 0.06;

class PcmPlayer extends AudioWorkletProcessor {
  constructor() {
    super();
    this.buf = new Float32Array(RATE * 2); // 0.5 s ring
    this.r = 0;
    this.w = 0;
    this.n = 0;
    this.playing = false;
    this.port.onmessage = (e) => {
      const x = new Float32Array(e.data);
      const cap = this.buf.length;
      for (let i = 0; i < x.length; i++) {
        this.buf[this.w] = x[i];
        this.w = (this.w + 1) % cap;
      }
      this.n += x.length;
      if (this.n > cap) { this.n = cap; this.r = this.w; } // overflow: the oldest was overwritten, read from there
      if (this.n > TOO_MUCH) { const drop = (this.n - KEEP) & ~1; this.r = (this.r + drop) % cap; this.n -= drop; }
    };
  }

  process(_inputs, outputs) {
    const out = outputs[0];
    const L = out[0];
    const R = out[1] || out[0];
    const frames = L.length;
    if (!this.playing && this.n >= START) this.playing = true;
    if (!this.playing || this.n < frames * 2) {
      L.fill(0); R.fill(0);
      if (this.n < frames * 2) this.playing = false; // ran dry: wait for a little buffer again
      return true;
    }
    const cap = this.buf.length;
    for (let i = 0; i < frames; i++) {
      L[i] = this.buf[this.r];
      R[i] = this.buf[(this.r + 1) % cap];
      this.r = (this.r + 2) % cap;
    }
    this.n -= frames * 2;
    return true;
  }
}

registerProcessor('pcm-player', PcmPlayer);
