import { LiveTap } from "./live-tap.js";

// Microphone recording that follows the exam clock. One clip per question:
// start when the clock starts, pause and resume with it, mark phase changes,
// stop when the examiner moves on.
//
// The microphone is opened only after the examinee has agreed (see app.js) and
// released as soon as the round leaves the question view, so the browser's
// "microphone in use" indicator is honest.

/** Pick the first container/codec this browser can record. Exported for tests. */
export function pickMimeType(isSupported) {
  const candidates = ["audio/webm;codecs=opus", "audio/ogg;codecs=opus", "audio/mp4;codecs=mp4a.40.2", "audio/mp4", "audio/webm"];
  return candidates.find((t) => isSupported(t)) ?? "";
}

export const extensionFor = (mime) => (mime.includes("mp4") ? "m4a" : mime.includes("ogg") ? "ogg" : "webm");

/**
 * Tracks recorded time (pauses excluded) and phase marks. Pure, so it can be
 * tested without a microphone.
 */
export class RecordedTime {
  constructor() { this.ms = 0; this.since = null; this.marks = []; this.speakers = [{ speaker: "examinee", atMs: 0 }]; }
  resume(now) { if (this.since === null) this.since = now; }
  pause(now) { if (this.since !== null) { this.ms += now - this.since; this.since = null; } }
  at(now) { return this.ms + (this.since === null ? 0 : Math.max(0, now - this.since)); }
  mark(phase, now) {
    const atMs = this.at(now);
    const last = this.marks[this.marks.length - 1];
    if (last && last.phase === phase) return;
    if (last && last.atMs === atMs) last.phase = phase;  // two marks at the same moment: keep the newer
    else this.marks.push({ phase, atMs });
  }
  /** Who is talking from now on: "examinee" or "examiner". */
  speaker(speaker, now) {
    const atMs = this.at(now);
    const last = this.speakers[this.speakers.length - 1];
    if (last.speaker === speaker) return;
    if (last.atMs === atMs) last.speaker = speaker;
    else this.speakers.push({ speaker, atMs });
  }
}

export class AnswerRecorder {
  constructor() {
    this.stream = null;
    this.rec = null;
    this.chunks = [];
    this.time = null;
    this.meta = null;
    this.mimeType = "";
    this.tap = null;
    this.speakerNow = "examinee";
    // Set by the app to receive live speech segments: (segment, meta) => void
    this.onSegment = null;
  }

  static supported() {
    return !!(navigator.mediaDevices?.getUserMedia && window.MediaRecorder);
  }

  get active() { return this.rec !== null; }
  get recording() { return this.rec?.state === "recording"; }

  /** Ask for the microphone. Throws a DOMException (NotAllowedError, NotFoundError …) on failure. */
  async open() {
    if (this.stream) return;
    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
    });
  }

  /** Start a new clip for a question. `meta` is copied onto the saved clip. */
  async begin(meta, phase, now = performance.now()) {
    await this.open();
    if (this.rec) throw new Error("A clip is already being recorded");
    this.mimeType = pickMimeType((t) => MediaRecorder.isTypeSupported(t));
    this.rec = new MediaRecorder(this.stream, { ...(this.mimeType ? { mimeType: this.mimeType } : {}), audioBitsPerSecond: 32000 });
    this.mimeType = this.rec.mimeType || this.mimeType;
    this.chunks = [];
    this.rec.ondataavailable = (e) => { if (e.data.size) this.chunks.push(e.data); };
    this.time = new RecordedTime();
    this.meta = meta;
    this.rec.start(1000);
    this.time.resume(now);
    this.time.mark(phase, now);
    this.speakerNow = "examinee";
    if (this.onSegment && LiveTap.supported()) {
      try {
        this.tap ??= new LiveTap((seg, meta) => this.onSegment(seg, meta));
        await this.tap.open(this.stream);
        this.tap.begin(this.meta);
      } catch (e) { console.warn("live transcription tap failed", e); this.tap = null; }
    }
  }

  /** Mark who is speaking and cut the live segment there, so each segment has one speaker. */
  setSpeaker(speaker, now = performance.now()) {
    if (!this.rec || this.speakerNow === speaker) return;
    this.speakerNow = speaker;
    this.time.speaker(speaker, now);
    this.tap?.cut();
  }

  pause(now = performance.now()) {
    if (this.rec?.state === "recording") { this.rec.pause(); this.time.pause(now); this.tap?.pause(); }
  }

  resume(now = performance.now()) {
    if (this.rec?.state === "paused") { this.rec.resume(); this.time.resume(now); this.tap?.resume(); }
  }

  mark(phase, now = performance.now()) { this.time?.mark(phase, now); }

  /** Stop the current clip and return it (without the id/seq the caller assigns), or null if nothing was recorded. */
  async end(now = performance.now()) {
    const rec = this.rec;
    if (!rec) return null;
    this.time.pause(now);
    this.tap?.end();
    const stopped = new Promise((resolve) => { rec.onstop = resolve; });
    if (rec.state !== "inactive") rec.stop();
    await stopped;
    this.rec = null;
    const blob = new Blob(this.chunks, { type: this.mimeType || "audio/webm" });
    this.chunks = [];
    if (!blob.size || this.time.ms < 300) return null;
    return { ...this.meta, mimeType: blob.type, durationMs: Math.round(this.time.ms), marks: this.time.marks, speakers: this.time.speakers, blob, createdAt: new Date().toISOString() };
  }

  /** Release the microphone. Call when leaving the question view. */
  close() {
    this.tap?.close(); this.tap = null;
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
  }
}

/**
 * Chrome's MediaRecorder writes WebM without a duration, so <audio> shows no
 * length and cannot seek until it has read to the end. Seeking far ahead once
 * makes the browser compute the duration.
 */
export function fixDuration(audio) {
  audio.addEventListener("loadedmetadata", function onMeta() {
    audio.removeEventListener("loadedmetadata", onMeta);
    if (audio.duration !== Infinity) return;
    const reset = () => { audio.removeEventListener("durationchange", reset); audio.currentTime = 0; };
    audio.addEventListener("durationchange", reset);
    audio.currentTime = 1e7;
  });
}
