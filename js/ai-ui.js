// UI for LLM analysis: endpoint settings on the start page, and per-question
// analysis in the summary. The examiner stays in charge: suggestions only land
// in the round when the examiner chooses to use them, and never overwrite the
// examiner's own ratings.

import { PRESETS, chatJSON, listModels, isLocalUrl, hostOf, LlmError } from "./llm.js";
import { buildPrompt, buildSchema, validateAnalysis, fillUnrated, buildProbePrompt, buildProbeSchema, validateProbe } from "./analysis.js";
import { store } from "./store.js";

let ctx = null;              // helpers from app.js
const jobs = new Map();      // `${recordId}|${qid}` → { error? }

/**
 * ctx: { S, esc, $, pack(), persist(rec), rerender(rec), transcripts(rec) → Map qid → [{label,text}] }
 */
export function initAi(c) { ctx = c; }

// ---------------------------------------------------------------- settings

function loadCfg() {
  const saved = store.loadAi();
  // One-time move off the earlier preset default (Opus) to the current one (Sonnet)
  if (saved && !saved.v && saved.preset === "anthropic" && saved.model === "claude-opus-5-5") {
    saved.model = PRESETS.find((p) => p.id === "anthropic").model;
    saved.v = 2; store.saveAi(saved);
  }
  const preset = PRESETS.find((p) => p.id === saved?.preset) ?? PRESETS[0];
  return {
    preset: preset.id,
    provider: saved?.provider ?? preset.provider,
    baseUrl: saved?.baseUrl ?? preset.baseUrl,
    model: saved?.model ?? preset.model,
    liveProbes: !!saved?.liveProbes,
  };
}

/** Live follow-up suggestions are on and an endpoint is configured. */
export const liveProbesOn = () => !!aiConfig()?.liveProbes;

/** The settings plus key, or null when something required is missing. */
export function aiConfig() {
  const c = loadCfg();
  if (!c.baseUrl || !c.model) return null;
  return { ...c, apiKey: store.loadAiKey() };
}

export function errText(e) {
  const { S } = ctx;
  if (e instanceof LlmError) {
    const base = S.aiErr[e.kind] ?? S.aiErr.request;
    const detail = e.kind === "network" ? ` ${S.aiCorsHint}` : e.message && e.kind !== "config" ? ` (${e.message.slice(0, 200)})` : "";
    return base + detail;
  }
  return String(e?.message || e);
}

export function renderAiSettings(el) {
  const { S, esc } = ctx;
  const c = loadCfg();
  el.innerHTML = `
    <details class="aiset" ${aiConfig() ? "" : "open"}>
      <summary><b>${S.aiHeading}</b> <span class="muted small" id="aiSumLine"></span></summary>
      <p class="small muted">${S.aiIntro}</p>
      <div class="aigrid small">
        <label>${S.aiPreset}<select id="aiPreset">${PRESETS.map((p) => `<option value="${p.id}">${esc(p.label)}</option>`).join("")}</select></label>
        <label>${S.aiFormat}<select id="aiProvider"><option value="openai">${S.aiFormatOpenai}</option><option value="anthropic">${S.aiFormatAnthropic}</option></select></label>
        <label class="wide">${S.aiBaseUrl}<input type="text" id="aiBase" spellcheck="false" autocomplete="off"></label>
        <label class="wide">${S.aiModel}<span class="row" style="gap:6px;flex-wrap:nowrap"><input type="text" id="aiModel" list="aiModels" spellcheck="false" autocomplete="off"><button type="button" class="small" id="aiList">${S.aiFetchModels}</button></span><datalist id="aiModels"></datalist></label>
        <label class="wide">${S.aiKey}<input type="password" id="aiKeyIn" autocomplete="off" placeholder="${S.aiKeyPlaceholder}"></label>
        <label class="row wide" style="gap:6px"><input type="checkbox" id="aiRemember"> ${S.aiRemember}</label>
        <label class="row wide" style="gap:6px"><input type="checkbox" id="aiLive"> ${S.aiLiveOpt}</label>
      </div>
      <p class="small muted">${S.aiLiveNote}</p>
      <p class="small muted">${S.aiKeyNote}</p>
      <p class="small" id="aiWhere"></p>
      <div class="row"><button type="button" id="aiTest">${S.aiTest}</button><span class="small" id="aiMsg" aria-live="polite"></span></div>
    </details>`;
  const $ = (id) => el.querySelector("#" + id);
  $("aiPreset").value = c.preset; $("aiProvider").value = c.provider;
  $("aiBase").value = c.baseUrl; $("aiModel").value = c.model;
  $("aiKeyIn").value = store.loadAiKey();
  $("aiRemember").checked = store.aiKeyRemembered();
  $("aiLive").checked = c.liveProbes;

  const save = () => {
    store.saveAi({ v: 2, preset: $("aiPreset").value, provider: $("aiProvider").value, baseUrl: $("aiBase").value.trim(), model: $("aiModel").value.trim(), liveProbes: $("aiLive").checked });
    store.saveAiKey($("aiKeyIn").value.trim(), $("aiRemember").checked);
    const base = $("aiBase").value.trim();
    $("aiWhere").textContent = !base ? "" : isLocalUrl(base) ? S.aiLocalNote : S.aiCloudNote(hostOf(base));
    const cfg = aiConfig();
    $("aiSumLine").textContent = cfg ? `· ${cfg.model} · ${hostOf(cfg.baseUrl)}` : "";
  };
  $("aiPreset").onchange = () => {
    const p = PRESETS.find((x) => x.id === $("aiPreset").value);
    $("aiProvider").value = p.provider;
    if (p.id !== "custom") $("aiBase").value = p.baseUrl;
    $("aiModel").value = p.model;
    $("aiModels").innerHTML = "";
    save();
  };
  for (const id of ["aiProvider", "aiBase", "aiModel", "aiKeyIn", "aiRemember", "aiLive"]) $(id).onchange = save;
  $("aiBase").oninput = $("aiModel").oninput = $("aiKeyIn").oninput = save;
  save();

  $("aiList").onclick = async () => {
    $("aiMsg").textContent = S.aiTesting;
    try {
      const ids = await listModels({ provider: $("aiProvider").value, baseUrl: $("aiBase").value.trim(), apiKey: $("aiKeyIn").value.trim() });
      $("aiModels").innerHTML = ids.map((m) => `<option value="${esc(m)}">`).join("");
      $("aiMsg").textContent = S.aiModelsFound(ids.length);
      if (!$("aiModel").value && ids.length) { $("aiModel").value = ids[0]; save(); }
    } catch (e) { $("aiMsg").textContent = errText(e); }
  };
  $("aiTest").onclick = async () => {
    const cfg = aiConfig();
    $("aiMsg").textContent = S.aiTesting;
    const t0 = performance.now();
    try {
      const schema = { type: "object", additionalProperties: false, required: ["ok"], properties: { ok: { type: "boolean" } } };
      const out = await chatJSON(cfg ?? loadCfg(), { system: "Reply with JSON only.", user: 'Reply with {"ok": true}.', schema, schemaName: "ping", maxTokens: 400 });
      if (out.json?.ok !== true) throw new LlmError("parse", JSON.stringify(out.json).slice(0, 100));
      $("aiMsg").textContent = S.aiTestOk(out.model, Math.round(performance.now() - t0));
    } catch (e) { $("aiMsg").textContent = errText(e); }
  };
}

// ---------------------------------------------------------------- analysis in the summary

const jobKey = (rec, qid) => `${rec.id}|${qid}`;

/** Fill the summary's AI section. `box` is an empty container. */
export async function renderAiSummary(rec, box) {
  const { S, esc } = ctx;
  const P = ctx.pack();
  const transcripts = await ctx.transcripts(rec);
  const cfg = aiConfig();
  const qs = rec.questionIds.map((id) => P.byQ.get(id)).filter(Boolean);
  const withText = qs.filter((q) => transcripts.get(q.id)?.length);
  box.closest("[data-ai-wrap]").hidden = !withText.length && !rec.ai;
  if (!withText.length) return;

  const missing = withText.filter((q) => !rec.ai?.[q.id] && !jobs.has(jobKey(rec, q.id)));
  box.innerHTML = `
    ${cfg ? "" : `<p class="small muted">${S.aiNotConfigured}</p>`}
    <div class="consent" data-consent hidden></div>
    ${cfg && missing.length > 1 ? `<button class="small" data-all>${S.aiAnalyzeAll}</button>` : ""}
    ${qs.map((q, i) => `<div class="aiq" data-q="${esc(q.id)}"><h4>${i + 1}. ${esc(q.text.length > 90 ? q.text.slice(0, 88) + "…" : q.text)}</h4><div data-body></div></div>`).join("")}`;
  qs.forEach((q) => paintQuestion(rec, q, box, transcripts));
  box.querySelector("[data-all]")?.addEventListener("click", () => withConsent(rec, box, async () => {
    for (const q of missing) await analyze(rec, q, box, transcripts);
  }));
}

function paintQuestion(rec, q, box, transcripts) {
  const { S, esc } = ctx;
  const el = box.querySelector(`[data-q="${CSS.escape(q.id)}"] [data-body]`);
  if (!el) return;
  const job = jobs.get(jobKey(rec, q.id));
  const res = rec.ai?.[q.id];
  const has = transcripts.get(q.id)?.length;
  const cfg = aiConfig();
  if (job && !job.error) { el.innerHTML = `<p class="small muted"><span class="spinner" aria-hidden="true"></span> ${S.aiWorking}</p>`; return; }
  const err = job?.error ? `<p class="small errtext">${esc(job.error)}</p>` : "";
  if (!res) {
    el.innerHTML = err + (!has ? `<p class="small muted">${S.aiNeedTranscript}</p>` : (cfg ? `<button class="small" data-go>${S.aiAnalyze}</button>` : "") + peek());
    if (has) bindPeek(el, q, transcripts);
    el.querySelector("[data-go]")?.addEventListener("click", () => withConsent(rec, box, () => analyze(rec, q, box, transcripts)));
    return;
  }
  el.innerHTML = err + renderResult(rec, q, res) + peek();
  bindPeek(el, q, transcripts);
  el.querySelector("[data-fill]")?.addEventListener("click", () => {
    const n = fillUnrated(rec.answers[q.id], res.result);
    ctx.persist(rec);
    ctx.rerender(rec, S.aiFilled(n));
  });
  el.querySelector("[data-light]")?.addEventListener("click", () => {
    rec.answers[q.id].light = res.result.light;
    ctx.persist(rec);
    ctx.rerender(rec);
  });
  el.querySelector("[data-again]")?.addEventListener("click", () => withConsent(rec, box, () => analyze(rec, q, box, transcripts)));
}

const peek = () => `<details class="aipeek small"><summary>${ctx.S.aiPeek}</summary><p class="muted" data-peek-size></p><pre class="copy" data-peek></pre></details>`;

/** Fill the preview with the exact prompt only when opened. */
function bindPeek(el, q, transcripts) {
  const d = el.querySelector(".aipeek");
  if (!d) return;
  d.addEventListener("toggle", () => {
    if (!d.open || d.dataset.done) return;
    const { system, user } = buildPrompt(ctx.pack(), q, transcripts.get(q.id) ?? []);
    const text = `[system]
${system}

[user]
${user}`;
    d.querySelector("[data-peek]").textContent = text;
    d.querySelector("[data-peek-size]").textContent = ctx.S.aiPeekSize(text.length, Math.round(text.length / 3.5));
    d.dataset.done = "1";
  });
}

function renderResult(rec, q, res) {
  const { S, esc } = ctx;
  const P = ctx.pack();
  const r = res.result, a = rec.answers[q.id];
  const lightName = (l) => S.lightName[l] ?? S.lightName[""];
  const word = (v) => (v ? S[v] : S.unrated);
  const quote = (x) => x?.evidence ? `<div class="aiquote">”${esc(x.evidence)}”${x.quoteFound ? "" : ` <span class="warn" title="${S.aiQuoteMissing}">⚠ ${S.aiQuoteMissing}</span>`}</div>` : "";
  const rows = (items, aiMap, exMap, textOf) => items.map((it) => {
    const ai = aiMap[it.id], ex = exMap[it.id];
    const diff = ai && ex && ai.rating !== ex;
    return `<tr><td>${esc(textOf(it))}${quote(ai)}</td><td><span class="pill ${ex ? { ja: "g", delvis: "y", nej: "r" }[ex] : "n"}">${word(ex)}</span></td><td><span class="pill ${ai ? { ja: "g", delvis: "y", nej: "r" }[ai.rating] : "n"}${diff ? " diff" : ""}">${ai ? word(ai.rating) : "–"}</span></td></tr>`;
  }).join("");
  const table = (title, body) => `<h5>${title}</h5><div class="tbl"><table class="aitbl"><thead><tr><th>${S.aiColItem}</th><th>${S.aiColExaminer}</th><th>${S.aiColAi}</th></tr></thead><tbody>${body}</tbody></table></div>`;
  const effLight = a.pass ? "r" : a.light;
  const unfilled = Object.keys(r.listenFor).some((id) => !a.listen[id]) || Object.keys(r.criteria).some((id) => !a.criteria[id]);
  const termEntries = Object.entries(r.terms);
  const listenText = (id) => q.listenFor.find((l) => l.id === id)?.text ?? id;
  return `
    ${r.summary ? `<p>${esc(r.summary)}</p>` : ""}
    ${r.light ? `<p class="small">${S.aiSuggestedLight}: <span class="pill ${r.light}">${lightName(r.light)}</span> <span class="muted">(${S.aiExaminerLight}: ${lightName(effLight)})</span>
      ${!effLight ? ` <button class="small" data-light>${S.aiUseLight}</button>` : ""}</p>` : ""}
    ${table(S.aiListen, rows(q.listenFor, r.listenFor, a.listen, (l) => l.text))}
    ${table(S.aiCriteria, rows(P.criteria.filter((c) => r.criteria[c.id]), r.criteria, a.criteria, (c) => c.text))}
    ${termEntries.length ? `<h5>${S.aiTerms}</h5><p class="small">${termEntries.map(([id, use]) => `${esc(P.byTerm.get(id)?.term ?? id)}: <i>${S.aiTermUse[use]}</i>`).join(" · ")}</p>` : ""}
    ${r.gaps.length ? `<h5>${S.aiGaps}</h5><ul class="small">${r.gaps.map((g) => `<li>${esc(g.text)}${g.listenId ? ` <span class="muted">· ${esc(listenText(g.listenId))}</span>` : ""}</li>`).join("")}</ul>` : ""}
    ${r.errors.length ? `<h5>${S.aiErrors}</h5><ul class="small">${r.errors.map((e) => `<li>”${esc(e.quote)}”${e.quoteFound ? "" : ` <span class="warn">⚠</span>`}: ${esc(e.issue)}</li>`).join("")}</ul>` : ""}
    ${r.probe ? `<h5>${S.aiProbe}</h5><p class="aiprobe">${esc(r.probe)}</p>` : ""}
    <p class="small muted">${esc(S.aiMeta(res.model, res.host, new Date(res.at).toLocaleString("sv-SE", { dateStyle: "short", timeStyle: "short" })))}</p>
    <div class="row">${unfilled ? `<button class="small primary" data-fill>${S.aiFill}</button>` : ""}<button class="small" data-again>${S.aiReanalyze}</button></div>`;
}

/** True when sending this round's transcripts needs the examinee's yes first. */
export function needsConsent(rec) {
  const cfg = aiConfig();
  return !!cfg && !isLocalUrl(cfg.baseUrl) && rec.aiConsent?.host !== hostOf(cfg.baseUrl);
}

/** Record consent for the configured host on this round. */
export function grantConsent(rec) {
  const cfg = aiConfig();
  if (cfg) rec.aiConsent = { host: hostOf(cfg.baseUrl), at: new Date().toISOString() };
}

/**
 * Ask for consent in `panel` (an element that can be shown). Resolves true
 * when the examiner confirms, or at once when no consent is needed.
 */
export function askConsent(rec, panel) {
  const { S } = ctx;
  if (!aiConfig()) return Promise.resolve(false);
  if (!needsConsent(rec)) return Promise.resolve(true);
  const host = hostOf(aiConfig().baseUrl);
  return new Promise((resolve) => {
    panel.innerHTML = `<h3>${S.aiConsentHeading}</h3><p>${ctx.esc(S.aiConsentText(rec.examinee, host))}</p>
      <div class="row"><button class="primary" data-yes>${S.aiConsentYes}</button><button data-no>${S.aiConsentNo}</button></div>`;
    panel.hidden = false;
    panel.scrollIntoView({ block: "nearest" });
    panel.querySelector("[data-yes]").onclick = () => { grantConsent(rec); ctx.persist(rec); panel.hidden = true; resolve(true); };
    panel.querySelector("[data-no]").onclick = () => { panel.hidden = true; resolve(false); };
  });
}

async function withConsent(rec, box, action) {
  if (await askConsent(rec, box.querySelector("[data-consent]"))) action();
}

/**
 * Analyse one question's answer and store the result on the round. `parts` is
 * the transcript as [{ label, speaker, text }]. Throws LlmError on failure.
 */
export async function analyzeQuestion(rec, q, parts) {
  const cfg = aiConfig();
  const P = ctx.pack();
  const { system, user } = buildPrompt(P, q, parts);
  const out = await chatJSON(cfg, { system, user, schema: buildSchema(P, q), schemaName: "answer_analysis" });
  // Only the examinee's own words count as evidence
  const text = parts.filter((p) => p.speaker !== "examiner").map((p) => p.text).join(" ");
  rec.ai ??= {};
  rec.ai[q.id] = { result: validateAnalysis(out.json, P, q, text), model: out.model, host: hostOf(cfg.baseUrl), at: new Date().toISOString(), jsonMode: out.jsonMode };
  ctx.persist(rec);
  return rec.ai[q.id];
}

/** Mid-answer check. Resolves to { question, why, listenId } or null. */
export async function suggestProbe(q, parts, previous) {
  const cfg = aiConfig();
  const P = ctx.pack();
  const { system, user } = buildProbePrompt(P, q, parts, previous);
  const out = await chatJSON(cfg, { system, user, schema: buildProbeSchema(q), schemaName: "followup", maxTokens: 1500 });
  return { probe: validateProbe(out.json, q, previous), model: out.model };
}

export { renderResult as renderAnalysis };

async function analyze(rec, q, box, transcripts) {
  const cfg = aiConfig();
  const P = ctx.pack();
  const key = jobKey(rec, q.id);
  if (!cfg || (jobs.has(key) && !jobs.get(key).error)) return;
  const parts = transcripts.get(q.id) ?? [];
  jobs.set(key, {});
  paintQuestion(rec, q, box, transcripts);
  try {
    await analyzeQuestion(rec, q, parts);
    jobs.delete(key);
  } catch (e) {
    console.warn("analysis failed", e);
    jobs.set(key, { error: errText(e) });
  }
  // The summary may have been re-rendered meanwhile: paint into whatever box is live now
  const live = document.querySelector("[data-ai-box]");
  if (live) paintQuestion(rec, q, live, transcripts);
}
