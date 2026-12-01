// Taps the microphone stream next to MediaRecorder and turns it into speech
// segments (see segmenter.js) in recorded time: time is counted only while
// recording, so segment times line up with the saved clip and its phase marks.
// Each segment is resampled to 16 kHz for Whisper before it is handed on.

import { Segmenter } from "./segmenter.js";

export class LiveTap {
  /** onSegment({ samples16k, startMs, endMs, speechMs }, meta) */
  constructor(onSegment) {
    this.onSegment = onSegment;
    this.ctx = null; this.node = null; this.src = null;
    this.seg = null;
    this.recording = false;
    this.samples = 0;     // samples taken while recording, the recorded clock
  }

  static supported() {
    return typeof AudioWorkletNode !== "undefined" && typeof OfflineAudioContext !== "undefined";
  }

  async open(stream) {
    if (this.ctx) return;
    this.ctx = new AudioContext();
    await this.ctx.audioWorklet.addModule(new URL("./pcm-worklet.js", import.meta.url));
    this.src = this.ctx.createMediaStreamSource(stream);
    this.node = new AudioWorkletNode(this.ctx, "pcm-tap");
    this.node.port.onmessage = ({ data }) => {
      if (!this.recording || !this.seg) return;
      const atMs = (this.samples / this.ctx.sampleRate) * 1000;
      this.samples += data.length;
      this.seg.push(data, atMs);
    };
    this.src.connect(this.node);
    // Keep the graph pulling without making a sound
    const mute = this.ctx.createGain(); mute.gain.value = 0;
    this.node.connect(mute); mute.connect(this.ctx.destination);
  }

  /** New clip: restart the recorded clock and the segmenter. `meta` travels with its segments. */
  begin(meta) {
    this.samples = 0;
    this.seg = new Segmenter(this.ctx.sampleRate, (s) => this.emit(s, meta));
    this.recording = true;
    this.ctx.resume?.();
  }
  pause() { this.recording = false; this.seg?.flush(); }
  resume() { this.recording = true; }
  /** Cut the current segment now (speaker switch). */
  cut() { this.seg?.flush(); }
  end() { this.recording = false; this.seg?.flush(); this.seg = null; }

  async emit(s, meta) {
    try {
      const samples16k = await resampleTo16k(s.samples, s.sampleRate);
      this.onSegment({ samples16k, startMs: s.startMs, endMs: s.endMs, speechMs: s.speechMs }, meta);
    } catch (e) { console.warn("segment resample failed", e); }
  }

  close() {
    try { this.src?.disconnect(); this.node?.disconnect(); this.ctx?.close(); } catch { /* already closed */ }
    this.ctx = this.node = this.src = this.seg = null;
    this.recording = false;
  }
}

/** High-quality resampling through the browser's own audio engine. */
export async function resampleTo16k(samples, rate) {
  if (rate === 16000) return samples;
  const len = Math.ceil((samples.length * 16000) / rate);
  const off = new OfflineAudioContext(1, len, 16000);
  const buf = off.createBuffer(1, samples.length, rate);
  buf.copyToChannel(samples, 0);
  const node = off.createBufferSource();
  node.buffer = buf; node.connect(off.destination); node.start();
  return (await off.startRendering()).getChannelData(0);
}
