// Splits a live audio stream into speech segments at pauses, so each piece can
// be transcribed while the examinee keeps talking. Pure: feed it samples with
// their position in recorded time, get segments back. No audio APIs here.
//
// How it decides:
// - Audio is measured in 30 ms frames. A frame is speech when its loudness is
//   clearly above the running noise floor.
// - A segment closes at a pause (default 0.6 s of non-speech) once it holds at
//   least 2.5 s, or at 25 s regardless, cut at the quietest recent frame so
//   words are rarely split.
// - Segments with too little speech are dropped: Whisper invents text on silence.
// - flush() closes the current segment at once (clock paused, speaker switch).

export const SEG_DEFAULTS = {
  frameMs: 30,
  pauseMs: 600,       // silence that ends a segment
  minSegMs: 2500,     // do not cut shorter than this at a pause
  maxSegMs: 25000,    // always cut by this length (Whisper's window is 30 s)
  preRollMs: 200,     // keep a little audio before speech starts
  minSpeechMs: 300,   // drop segments with less speech than this
  floorInit: 0.003,   // starting noise floor (RMS)
  speechRatio: 3,     // speech when RMS > floor × ratio …
  speechMin: 0.008,   // … and above this absolute level
};

export class Segmenter {
  constructor(sampleRate, onSegment, opts = {}) {
    this.rate = sampleRate;
    this.o = { ...SEG_DEFAULTS, ...opts };
    this.onSegment = onSegment;
    this.frameLen = Math.round((sampleRate * this.o.frameMs) / 1000);
    this.floor = this.o.floorInit;
    this.pending = new Float32Array(0);   // samples not yet framed
    this.pendingAt = 0;                   // recorded ms of pending[0]
    this.frames = [];                     // current segment: { data, atMs, rms, speech }
    this.preRoll = [];                    // frames kept before speech starts
    this.silentRun = 0;                   // ms of non-speech at the segment's end
    this.speechMs = 0;
  }

  /** Add samples that start at `atMs` in recorded time. */
  push(samples, atMs) {
    if (!this.pending.length) this.pendingAt = atMs;
    const merged = new Float32Array(this.pending.length + samples.length);
    merged.set(this.pending); merged.set(samples, this.pending.length);
    let off = 0;
    while (merged.length - off >= this.frameLen) {
      const data = merged.slice(off, off + this.frameLen);
      this.frame(data, this.pendingAt + (off / this.rate) * 1000);
      off += this.frameLen;
    }
    this.pendingAt += (off / this.rate) * 1000;
    this.pending = merged.slice(off);
  }

  frame(data, atMs) {
    let sum = 0;
    for (let i = 0; i < data.length; i++) sum += data[i] * data[i];
    const rms = Math.sqrt(sum / data.length);
    const speech = rms > Math.max(this.floor * this.o.speechRatio, this.o.speechMin);
    // Noise floor: falls quickly in quiet frames, rises slowly in loud ones
    this.floor = speech ? this.floor * 1.0005 : this.floor * 0.95 + rms * 0.05;
    const f = { data, atMs, rms, speech };

    if (!this.frames.length) {
      if (!speech) {
        this.preRoll.push(f);
        const keep = Math.ceil(this.o.preRollMs / this.o.frameMs);
        if (this.preRoll.length > keep) this.preRoll.shift();
        return;
      }
      this.frames = this.preRoll; this.preRoll = [];
    }
    this.frames.push(f);
    if (speech) { this.speechMs += this.o.frameMs; this.silentRun = 0; }
    else this.silentRun += this.o.frameMs;

    const lenMs = this.frames.length * this.o.frameMs;
    if (this.silentRun >= this.o.pauseMs && lenMs >= this.o.minSegMs) {
      // End at the middle of the pause
      this.emit(this.frames.length - Math.floor(this.silentRun / this.o.frameMs / 2));
    } else if (lenMs >= this.o.maxSegMs) {
      // Too long: cut at the quietest frame of the last 3 s
      const look = Math.min(this.frames.length - 1, Math.ceil(3000 / this.o.frameMs));
      let best = this.frames.length - 1;
      for (let i = this.frames.length - look; i < this.frames.length; i++) if (this.frames[i].rms < this.frames[best].rms) best = i;
      this.emit(best + 1);
    }
  }

  /** Emit frames[0..end) as a segment and keep the rest as the next one's start. */
  emit(end) {
    const take = this.frames.slice(0, end), rest = this.frames.slice(end);
    this.frames = [];
    this.silentRun = 0;
    const speechMs = take.filter((f) => f.speech).length * this.o.frameMs;
    this.speechMs = 0;
    if (take.length && speechMs >= this.o.minSpeechMs) {
      const samples = new Float32Array(take.length * this.frameLen);
      take.forEach((f, i) => samples.set(f.data, i * this.frameLen));
      this.onSegment({ samples, sampleRate: this.rate, startMs: take[0].atMs, endMs: take[take.length - 1].atMs + this.o.frameMs, speechMs });
    }
    // Leftover frames start the next segment only if they hold speech
    for (const f of rest) this.frame(f.data, f.atMs);
  }

  /** Close the current segment now (pause, speaker switch, end of clip). */
  flush() {
    if (this.pending.length) {
      const pad = new Float32Array(this.frameLen); pad.set(this.pending);
      this.pending = new Float32Array(0);
      this.frame(pad, this.pendingAt);
    }
    if (this.frames.length) this.emit(this.frames.length);
    this.preRoll = [];
  }
}
