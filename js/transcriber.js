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

/**
 * Transcribe a clip. Resolves to a transcript object (see transcript.js).
 * `onProgress` gets { stage: "queued" | "decode" | "download" | "transcribe", loaded?, total? }.
 */
export function transcribe(blob, { model, language, onProgress } = {}) {
  onProgress?.({ stage: "queued" });
  const run = async () => {
    onProgress?.({ stage: "decode" });
    const audio = await decodeTo16k(blob);
    const id = nextId++;
    const result = await new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject, onProgress });
      getWorker().postMessage({ id, type: "transcribe", audio, model, language }, [audio.buffer]);
    });
    const chunks = cleanChunks(result.chunks);
    return {
      text: chunks.map((c) => c.text).join(" ").replace(/\s+/g, " ").trim(),
      chunks,
      model,
      tier: result.tier,
      ms: result.ms,
      createdAt: new Date().toISOString(),
    };
  };
  const job = queue.then(run, run);
  queue = job.catch(() => {});
  return job;
}

export const transcriptionSupported = () =>
  typeof Worker !== "undefined" && typeof OfflineAudioContext !== "undefined" && typeof WebAssembly !== "undefined";
