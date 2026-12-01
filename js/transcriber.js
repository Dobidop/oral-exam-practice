// Main-thread side of transcription: decodes a recorded clip to 16 kHz mono
// and hands the samples to the worker. Jobs run one at a time, in order.

import { cleanChunks } from "./transcript.js";

const SAMPLE_RATE = 16000;
let worker = null;
let nextId = 1;
const pending = new Map();   // id → { resolve, reject, onProgress }
let queue = Promise.resolve();

function getWorker() {
  if (worker) return worker;
  worker = new Worker(new URL("./transcribe-worker.js", import.meta.url), { type: "module" });
  worker.onmessage = ({ data }) => {
    const job = pending.get(data.id);
    if (!job) return;
    if (data.type === "progress") job.onProgress?.(data);
    else if (data.type === "result") { pending.delete(data.id); job.resolve(data); }
    else if (data.type === "error") { pending.delete(data.id); job.reject(new Error(data.message)); }
  };
  worker.onerror = (e) => {
    // A failed import (offline, blocked CDN) lands here: fail every waiting job
    const err = new Error(e.message || "Transkriberingen kunde inte starta");
    for (const job of pending.values()) job.reject(err);
    pending.clear();
    worker?.terminate(); worker = null;
  };
  return worker;
}

/** Decode any recorded format the browser can play into 16 kHz mono samples. */
export async function decodeTo16k(blob) {
  const buf = await blob.arrayBuffer();
  // decodeAudioData resamples to the context's rate, so a 16 kHz context does the work
  const ctx = new OfflineAudioContext(1, 1, SAMPLE_RATE);
  const audio = await ctx.decodeAudioData(buf);
  if (audio.numberOfChannels === 1) return audio.getChannelData(0);
  const out = new Float32Array(audio.length);
  for (let ch = 0; ch < audio.numberOfChannels; ch++) {
    const d = audio.getChannelData(ch);
    for (let i = 0; i < d.length; i++) out[i] += d[i] / audio.numberOfChannels;
  }
  return out;
}

/** Run one job in the worker, in queue order. */
function enqueue(run) {
  const job = queue.then(run, run);
  queue = job.catch(() => {});
  return job;
}
function ask(msg, transfer, onProgress) {
  const id = nextId++;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject, onProgress });
    getWorker().postMessage({ id, ...msg }, transfer);
  });
}

/** Download and load a model ahead of time, so the first live segment does not wait. */
export function preload(model, onProgress) {
  return enqueue(() => ask({ type: "load", model }, [], onProgress));
}

/**
 * Transcribe 16 kHz mono samples (a live segment). Times in the result are
 * shifted by `offsetMs` so they sit in the clip's timeline.
 */
export function transcribeSamples(samples, { model, language, offsetMs = 0, onProgress } = {}) {
  return enqueue(async () => {
    const result = await ask({ type: "transcribe", audio: samples, model, language }, [samples.buffer], onProgress);
    const off = offsetMs / 1000;
    const chunks = cleanChunks(result.chunks).map((c) => ({
      text: c.text,
      start: c.start === null ? off : c.start + off,
      end: c.end === null ? null : c.end + off,
    }));
    return { chunks, tier: result.tier, ms: result.ms };
  });
}

/**
 * Transcribe a clip. Resolves to a transcript object (see transcript.js).
 * `onProgress` gets { stage: "queued" | "decode" | "download" | "transcribe", loaded?, total? }.
 */
export function transcribe(blob, { model, language, onProgress } = {}) {
  onProgress?.({ stage: "queued" });
  const run = async () => {
    onProgress?.({ stage: "decode" });
    const audio = await decodeTo16k(blob);
    const audioMs = Math.round((audio.length / SAMPLE_RATE) * 1000);
    const result = await ask({ type: "transcribe", audio, model, language }, [audio.buffer], onProgress);
    const chunks = cleanChunks(result.chunks);
    return {
      text: chunks.map((c) => c.text).join(" ").replace(/\s+/g, " ").trim(),
      chunks,
      model,
      tier: result.tier,
      ms: result.ms,
      audioMs,
      createdAt: new Date().toISOString(),
    };
  };
  return enqueue(run);
}

export const transcriptionSupported = () =>
  typeof Worker !== "undefined" && typeof OfflineAudioContext !== "undefined" && typeof WebAssembly !== "undefined";
