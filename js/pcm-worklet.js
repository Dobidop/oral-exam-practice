// AudioWorklet processor: copies microphone samples (first channel) to the
// main thread in ~100 ms batches. Runs on the audio thread.

class PcmTap extends AudioWorkletProcessor {
  constructor() {
    super();
    this.buf = new Float32Array(4096);
    this.n = 0;
    this.batch = Math.round(sampleRate / 10);
  }
  process(inputs) {
    const ch = inputs[0]?.[0];
    if (ch) {
      if (this.n + ch.length > this.buf.length) {
        const bigger = new Float32Array(this.buf.length * 2); bigger.set(this.buf.subarray(0, this.n)); this.buf = bigger;
      }
      this.buf.set(ch, this.n); this.n += ch.length;
      if (this.n >= this.batch) {
        const out = this.buf.slice(0, this.n);
        this.port.postMessage(out, [out.buffer]);
        this.n = 0;
      }
    }
    return true;
  }
}
registerProcessor("pcm-tap", PcmTap);
