// Settings for in-browser transcription. The library and the model weights are
// the only things the app ever downloads from outside; audio never leaves the
// device. To self-host, point these at your own copies.

export const TRANSFORMERS_URL = "https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.3.2";

// Model files per hardware tier. `gpuF16`: WebGPU with 16-bit float support,
// `gpu`: WebGPU without it, `cpu`: WebAssembly. Sizes are the download in MB,
// from the onnx-community repositories (Nov 2026).
export const ASR_MODELS = [
  {
    id: "kb-base", repo: "onnx-community/kb-whisper-base-ONNX", label: "KB-Whisper base", langs: ["sv"],
    dtype: { gpuF16: { encoder_model: "fp16", decoder_model_merged: "q4f16" }, gpu: { encoder_model: "fp32", decoder_model_merged: "q4" }, cpu: "q8" },
    mb: { gpuF16: 110, gpu: 206, cpu: 182 },
  },
  {
    id: "kb-tiny", repo: "onnx-community/kb-whisper-tiny-ONNX", label: "KB-Whisper tiny", langs: ["sv"],
    dtype: { gpuF16: { encoder_model: "fp16", decoder_model_merged: "q4f16" }, gpu: { encoder_model: "fp32", decoder_model_merged: "q4" }, cpu: "q8" },
    mb: { gpuF16: 62, gpu: 120, cpu: 120 },
  },
  {
    id: "kb-small", repo: "onnx-community/kb-whisper-small-ONNX", label: "KB-Whisper small", langs: ["sv"],
    dtype: { gpuF16: { encoder_model: "fp16", decoder_model_merged: "q4f16" }, gpu: { encoder_model: "fp32", decoder_model_merged: "q4" }, cpu: "q8" },
    mb: { gpuF16: 322, gpu: 586, cpu: 407 },
  },
  {
    id: "whisper-base", repo: "onnx-community/whisper-base", label: "Whisper base (flerspråkig)", langs: null,
    dtype: { gpuF16: { encoder_model: "fp16", decoder_model_merged: "fp16" }, gpu: { encoder_model: "fp32", decoder_model_merged: "q4" }, cpu: "q8" },
    mb: { gpuF16: 146, gpu: 206, cpu: 77 },
  },
];

/** Default model for a pack language: the Swedish-tuned model for Swedish, multilingual otherwise. */
export function defaultModel(lang) {
  return (ASR_MODELS.find((m) => m.langs?.includes(lang)) ?? ASR_MODELS.find((m) => !m.langs)).id;
}

// Whisper settings: 30 s windows with overlap, sentence-level timestamps
export const ASR_OPTIONS = { task: "transcribe", return_timestamps: true, chunk_length_s: 30, stride_length_s: 5 };
