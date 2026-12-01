// Provider layer for LLM calls. Two wire formats cover nearly every endpoint:
//
//   "openai"     POST {baseUrl}/chat/completions: OpenAI, Azure-style gateways,
//                OpenRouter, Groq, Mistral, LM Studio, Ollama (/v1), vLLM,
//                LiteLLM, llama.cpp server …
//   "anthropic"  POST {baseUrl}/v1/messages: Anthropic's own Messages API.
//
// Everything here is plain fetch with no SDK, so the app stays build-free. The
// API key is passed in per call and never stored by this module.

// The first preset is the default. Sonnet is plenty for rating one answer at a time.
export const PRESETS = [
  { id: "anthropic", label: "Anthropic (Claude)", provider: "anthropic", baseUrl: "https://api.anthropic.com", model: "claude-sonnet-5-5" },
  { id: "openai", label: "OpenAI", provider: "openai", baseUrl: "https://api.openai.com/v1", model: "" },
  { id: "openrouter", label: "OpenRouter", provider: "openai", baseUrl: "https://openrouter.ai/api/v1", model: "" },
  { id: "lmstudio", label: "LM Studio (lokalt)", provider: "openai", baseUrl: "http://localhost:1234/v1", model: "", local: true },
  { id: "ollama", label: "Ollama (lokalt)", provider: "openai", baseUrl: "http://localhost:11434/v1", model: "", local: true },
  { id: "custom", label: "Annan OpenAI-kompatibel adress", provider: "openai", baseUrl: "", model: "" },
];

const ANTHROPIC_VERSION = "2026-10-21";
// Models that take Anthropic's server-side refusal fallback ("default" routing)
const ANTHROPIC_FALLBACK_MODELS = /^claude-(opus-5-5|opus-5|fable-5-[12]|sonnet-5-5)$/;

export class LlmError extends Error {
  constructor(kind, message, status = null) { super(message); this.kind = kind; this.status = status; }
}

/** True for endpoints on this machine; nothing leaves the device then. */
export function isLocalUrl(url) {
  try {
    const h = new URL(url).hostname;
    return h === "localhost" || h === "127.0.0.1" || h === "[::1]" || h === "::1" || h.endsWith(".localhost");
  } catch { return false; }
}

export const hostOf = (url) => { try { return new URL(url).host; } catch { return url; } };

const trimSlash = (s) => String(s ?? "").trim().replace(/\/+$/, "");

/** Pull a JSON object out of model text: code fences, <think> blocks and chatter around it. */
export function extractJson(text) {
  let t = String(text ?? "").replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
  const fence = t.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) t = fence[1].trim();
  try { return JSON.parse(t); } catch { /* fall through */ }
  const a = t.indexOf("{"), b = t.lastIndexOf("}");
  if (a >= 0 && b > a) {
    try { return JSON.parse(t.slice(a, b + 1)); } catch { /* fall through */ }
  }
  throw new LlmError("parse", "Svaret var inte giltig JSON");
}

async function send(fetchFn, url, init) {
  let res;
  try { res = await fetchFn(url, init); }
  catch (e) {
    if (e?.name === "AbortError") throw new LlmError("aborted", "Avbrutet");
    // fetch only throws on network level: wrong address, server down, or CORS
    throw new LlmError("network", `Kunde inte nå ${hostOf(url)}`);
  }
  let body = null, raw = "";
  try { raw = await res.text(); body = raw ? JSON.parse(raw) : null; } catch { body = null; }
  if (!res.ok) {
    const msg = body?.error?.message ?? body?.message ?? body?.error ?? raw.slice(0, 300) ?? res.statusText;
    const kind = res.status === 401 || res.status === 403 ? "auth"
      : res.status === 404 ? "notfound"
      : res.status === 429 ? "ratelimit"
      : res.status >= 500 ? "server" : "request";
    throw new LlmError(kind, typeof msg === "string" ? msg : JSON.stringify(msg), res.status);
  }
  return body;
}

// The OpenAI-compatible JSON modes differ by server. Try the strictest first and
// remember per endpoint+model what worked, so later calls skip the failures.
const jsonModeCache = new Map();
const JSON_MODES = ["json_schema", "json_object", "none"];

async function openaiJSON(cfg, { system, user, schema, schemaName = "result", fetchFn, signal, maxTokens = 4000 }) {
  const url = `${trimSlash(cfg.baseUrl)}/chat/completions`;
  const headers = { "content-type": "application/json" };
  if (cfg.apiKey) headers.authorization = `Bearer ${cfg.apiKey}`;
  const key = `${url}|${cfg.model}`;
  const modes = jsonModeCache.has(key) ? [jsonModeCache.get(key)] : JSON_MODES;
  let lastErr;
  // Newer OpenAI models want max_completion_tokens; most other servers only know max_tokens
  let tokenParam = tokenParamCache.get(key) ?? "max_tokens";
  for (let i = 0; i < modes.length; i++) {
    const mode = modes[i];
    const body = {
      model: cfg.model,
      messages: [{ role: "system", content: system }, { role: "user", content: user }],
      [tokenParam]: maxTokens,
    };
    if (mode === "json_schema") body.response_format = { type: "json_schema", json_schema: { name: schemaName, schema, strict: true } };
    if (mode === "json_object") body.response_format = { type: "json_object" };
    try {
      const out = await send(fetchFn, url, { method: "POST", headers, body: JSON.stringify(body), signal });
      const choice = out?.choices?.[0];
      const text = choice?.message?.content ?? "";
      if (choice?.finish_reason === "length") throw new LlmError("truncated", "Svaret blev för långt och klipptes av");
      const json = extractJson(text);
      jsonModeCache.set(key, mode);
      return { json, model: out?.model ?? cfg.model, usage: out?.usage ?? null, jsonMode: mode };
    } catch (e) {
      lastErr = e;
      if (e instanceof LlmError && e.kind === "request" && tokenParam === "max_tokens" && /max_completion_tokens|max_tokens/.test(e.message)) {
        tokenParam = "max_completion_tokens"; tokenParamCache.set(key, tokenParam);
        i--; continue;   // same JSON mode, other token parameter
      }
      // Only a rejected request (400/422) or unparseable output is worth retrying with a looser mode
      if (!(e instanceof LlmError) || !(e.kind === "request" || e.kind === "parse")) throw e;
    }
  }
  throw lastErr;
}
const tokenParamCache = new Map();

async function anthropicJSON(cfg, { system, user, schema, fetchFn, signal, maxTokens = 16000 }) {
  const url = `${trimSlash(cfg.baseUrl)}/v1/messages`;
  const headers = {
    "content-type": "application/json",
    "anthropic-version": ANTHROPIC_VERSION,
    // Required for calls straight from a web page (CORS)
    "anthropic-dangerous-direct-browser-access": "true",
  };
  if (cfg.apiKey) headers.authorization = `Bearer ${cfg.apiKey}`;
  const body = {
    model: cfg.model,
    max_tokens: maxTokens,
    system,
    messages: [{ role: "user", content: user }],
    output_config: { format: { type: "json_schema", schema } },
  };
  if (ANTHROPIC_FALLBACK_MODELS.test(cfg.model)) {
    // On a safety decline the API re-runs the request on a suitable model
    headers["anthropic-beta"] = "server-side-fallback-2026-07-01";
    body.fallbacks = "default";
  }
  const out = await send(fetchFn, url, { method: "POST", headers, body: JSON.stringify(body), signal });
  if (out?.stop_reason === "refusal") throw new LlmError("refusal", "Modellen avböjde att svara");
  if (out?.stop_reason === "max_tokens") throw new LlmError("truncated", "Svaret blev för långt och klipptes av");
  const text = (out?.content ?? []).filter((b) => b.type === "text").map((b) => b.text).join("");
  return { json: extractJson(text), model: out?.model ?? cfg.model, usage: out?.usage ?? null, jsonMode: "json_schema" };
}

/**
 * Ask for a JSON object matching `schema`. `cfg` = { provider, baseUrl, model, apiKey }.
 * Resolves to { json, model, usage, jsonMode } or throws LlmError.
 */
export function chatJSON(cfg, opts) {
  if (!cfg?.baseUrl) throw new LlmError("config", "Ingen adress är angiven");
  if (!cfg?.model) throw new LlmError("config", "Ingen modell är angiven");
  const fetchFn = opts.fetchFn ?? globalThis.fetch.bind(globalThis);
  return cfg.provider === "anthropic" ? anthropicJSON(cfg, { ...opts, fetchFn }) : openaiJSON(cfg, { ...opts, fetchFn });
}

/** List model ids the endpoint offers (both formats serve GET …/models). */
export async function listModels(cfg, fetchFn = globalThis.fetch.bind(globalThis)) {
  const base = trimSlash(cfg.baseUrl);
  if (cfg.provider === "anthropic") {
    const headers = { "anthropic-version": ANTHROPIC_VERSION, "anthropic-dangerous-direct-browser-access": "true" };
    if (cfg.apiKey) headers.authorization = `Bearer ${cfg.apiKey}`;
    const out = await send(fetchFn, `${base}/v1/models?limit=100`, { headers });
    return (out?.data ?? []).map((m) => m.id);
  }
  const headers = cfg.apiKey ? { authorization: `Bearer ${cfg.apiKey}` } : {};
  const out = await send(fetchFn, `${base}/models`, { headers });
  return (out?.data ?? out?.models ?? []).map((m) => m.id ?? m.name).filter(Boolean).sort();
}
