// Web Worker that runs Whisper with transformers.js, so the page stays
// responsive. It receives 16 kHz mono samples, never files or URLs, so audio
// cannot leave the device from here. The only network traffic is the library
// and model weights (cached by the browser after the first download).

import { TRANSFORMERS_URL, ASR_MODELS, ASR_OPTIONS } from "./config.js";

let lib = null;           // the transformers.js module
let asr = null;           // loaded pipeline
let loadedKey = null;     // model + tier of `asr`
let tierPromise = null;

/** Pick the best hardware tier this browser offers. */
async function detectTier() {
  try {
    const adapter = await navigator.gpu?.requestAdapter();
    if (adapter) return adapter.features.has("shader-f16") ? "gpuF16" : "gpu";
  } catch { /* no WebGPU */ }
  return "cpu";
}

async function load(modelId, onProgress) {
  const model = ASR_MODELS.find((m) => m.id === modelId);
  if (!model) throw new Error(`Okänd modell: ${modelId}`);
  tierPromise ??= detectTier();
  let tier = await tierPromise;
  const key = `${modelId}/${tier}`;
  if (asr && loadedKey === key) return { tier };

  lib ??= await import(TRANSFORMERS_URL);
  lib.env.allowLocalModels = false;
  await asr?.dispose?.();
  asr = null; loadedKey = null;

  // Sum progress over all files of the model
  const files = new Map();
  const progress_callback = (p) => {
    if (p.status === "progress" && p.file) {
      files.set(p.file, { loaded: p.loaded ?? 0, total: p.total ?? 0 });
      let loaded = 0, total = 0;
      for (const f of files.values()) { loaded += f.loaded; total += f.total; }
      onProgress({ stage: "download", loaded, total });
    }
  };

  const make = (t) => lib.pipeline("automatic-speech-recognition", model.repo, {
    device: t === "cpu" ? "wasm" : "webgpu",
    dtype: model.dtype[t],
    progress_callback,
  });
  try {
    asr = await make(tier);
  } catch (e) {
    if (tier === "cpu") throw e;
    // WebGPU is still uneven across browsers: fall back to WebAssembly
    console.warn("WebGPU failed, falling back to WASM", e);
    tier = "cpu"; tierPromise = Promise.resolve("cpu");
    asr = await make(tier);
  }
  loadedKey = `${modelId}/${tier}`;
  return { tier };
}

self.onmessage = async ({ data }) => {
  const { id, type } = data;
  const post = (msg) => self.postMessage({ id, ...msg });
  try {
    if (type === "load") {
      const { tier } = await load(data.model, (p) => post({ type: "progress", ...p }));
      post({ type: "result", tier });
    } else if (type === "transcribe") {
      const { tier } = await load(data.model, (p) => post({ type: "progress", ...p }));
      post({ type: "progress", stage: "transcribe" });
      const t0 = performance.now();
      const out = await asr(data.audio, { ...ASR_OPTIONS, language: data.language || null });
      post({
        type: "result",
        text: out.text ?? "",
        chunks: (out.chunks ?? []).map((c) => ({ text: c.text, start: c.timestamp?.[0] ?? null, end: c.timestamp?.[1] ?? null })),
        tier,
        ms: Math.round(performance.now() - t0),
      });
    }
  } catch (e) {
    post({ type: "error", message: String(e?.message || e) });
  }
};
