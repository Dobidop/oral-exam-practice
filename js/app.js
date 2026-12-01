// UI for the oral practice exam. Course content comes from a pack (see pack.js);
// nothing course-specific lives in this file.

import S from "./strings.sv.js";
import { loadPackFromUrl, loadPackFromFiles, validatePack, indexPack } from "./pack.js";
import * as Clock from "./clock.js";
import { newRecord, emptyAnswer, summarize, exportText, RATINGS } from "./summary.js";
import { store, mergeHistory } from "./store.js";
import { AnswerRecorder, extensionFor, fixDuration } from "./recorder.js";
import { audioStore } from "./audio-store.js";
import { transcribe, transcribeSamples, preload, transcriptionSupported } from "./transcriber.js";
import { transcriptParts, transcriptText } from "./transcript.js";
import { ASR_MODELS, defaultModel } from "./config.js";
import { initAi, renderAiSettings, renderAiSummary, aiConfig, liveProbesOn, needsConsent, grantConsent, askConsent, analyzeQuestion, suggestProbe, errText } from "./ai-ui.js";
import { fillUnrated, shouldProbe } from "./analysis.js";
import { drawQuestions, questionHistory, reasonOf } from "./draw.js";
import { computeStats, examinees } from "./stats.js";
import { initEditor, openEditor } from "./editor.js";
import { blankPack } from "./editor-model.js";
import { isLocalUrl, hostOf } from "./llm.js";

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const VIEWS = ["packs", "setup", "run", "summary", "stats", "editor"];

let P = null;          // indexed pack
let packRef = null;    // { kind: "bundled", path } | { kind: "local", id }
let session = null;    // { record, qi, clock, done }
let history = [];
let prefs = store.loadPrefs();
let selSet = null;
let roundMode = "sets";   // "sets" | "draw" | "pick"
let drawn = [];           // question ids of the current draw
let picked = [];          // question ids chosen by hand, in order
let drawOpts = null;      // { n, categories, weighted, spread }
let bundled = [];
let packProblem = null; // { errors, warnings } from the last failed load
let rawPack = null;       // the pack as loaded, for the editor
const recorder = new AnswerRecorder();
const canRecord = AnswerRecorder.supported() && audioStore.available();
const canTranscribe = canRecord && transcriptionSupported();

// ---------------------------------------------------------------- boot

initAi({
  S, esc, $,
  pack: () => P,
  persist: persistRecord,
  rerender: (rec, msg) => { renderSummary(rec, summaryFromHistory); if (msg) $("aiFlash").textContent = msg; },
  transcripts: (rec) => transcriptMap(rec),
});
init();

async function init() {
  try { bundled = await (await fetch("packs/index.json", { cache: "no-cache" })).json(); }
  catch { bundled = []; }
  $("changePack").textContent = S.packChange;
  $("changePack").onclick = () => showPacks();
  $("statsBtn").textContent = S.statsBtn;
  $("editBtn").textContent = S.edBtn;
  $("editBtn").onclick = () => editPack(rawPack);
  initEditor({
    S, esc, root: $("editor"),
    download,
    onClose: () => { if (P) show("setup"); else showPacks(); },
    onSave: async (pack) => {
      if (!store.saveLocalPack(pack)) { alert(S.storageFull); return; }
      if (!(await openPack({ kind: "local", id: pack.id }))) showPacks();
    },
  });
  $("statsBtn").onclick = () => { statsWho = prefs.examinee || ""; renderStats(); show("stats"); };
  $("boot").remove();
  const last = store.loadLastPack();
  if (!(last && await openPack(last))) showPacks();
}

async function openPack(ref) {
  let raw = null, missing = [];
  try {
    if (ref.kind === "bundled") ({ pack: raw, missing } = await loadPackFromUrl(ref.path));
    else raw = store.loadLocalPacks()[ref.id] ?? null;
  } catch (e) {
    packProblem = { errors: [String(e.message || e)], warnings: [] };
    return false;
  }
  if (!raw) return false;
  if (missing.length) { packProblem = { errors: [S.packMissingFiles(missing.join(", "))], warnings: [] }; return false; }
  const v = validatePack(raw);
  if (v.errors.length) { packProblem = v; return false; }
  packProblem = null;

  rawPack = raw;
  P = indexPack(raw);
  P.warnings = v.warnings;
  P.examPack = P.exam;   // the pack's own timing; P.exam may carry this device's overrides
  applyTiming();
  packRef = ref;
  store.saveLastPack(ref);
  history = store.loadHistory(P.id);
  session = loadValidSession();
  selSet = session?.record.setId ?? P.sets[0]?.id ?? null;
  roundMode = !P.sets.length ? "draw" : (prefs.roundMode ?? "sets");
  drawn = []; picked = [];
  drawOpts = { n: P.sets[0]?.questions.length ?? 4, categories: null, weighted: true, spread: true };
  document.title = P.title;
  $("title").textContent = P.title;
  $("subtitle").textContent = P.subtitle ?? "";
  $("changePack").hidden = false;
  $("statsBtn").hidden = false;
  $("editBtn").hidden = false;
  buildSetup(); buildRun(); buildBank();
  show("setup");
  return true;
}

function loadValidSession() {
  const s = store.loadSession(P.id);
  if (!s?.record || s.record.packId !== P.id) return null;
  if (s.record.setId && !P.bySet.has(s.record.setId)) return null;
  if (!s.record.questionIds.every((id) => P.byQ.has(id))) return null;
  s.record.questionIds.forEach((id) => { s.record.answers[id] ??= emptyAnswer(); });
  s.clock ??= Clock.newClock();
  // A reload or a closed tab pauses the clock where it was last saved (tick
  // keeps the counters current to within 250 ms). Time away is never counted.
  s.clock.since = null;
  return s;
}

function show(view) {
  VIEWS.forEach((v) => { $(v).hidden = v !== view; });
  $("bankPanel").hidden = view !== "setup";
  $("histPanel").hidden = view !== "setup" || !history.length;
  if (view === "setup") renderSetup();
  window.scrollTo({ top: 0 });
}

// ---------------------------------------------------------------- pack picker

function showPacks() {
  const local = Object.values(store.loadLocalPacks());
  const card = (attrs, title, sub) => `<button class="packcard" ${attrs}><b>${esc(title)}</b><span class="small muted">${esc(sub)}</span></button>`;
  const prob = packProblem;
  $("packs").innerHTML = `
    <h2>${S.packHeading}</h2>
    <p class="small muted">${S.packIntro}</p>
    ${prob ? `<div class="errors" role="alert"><b>${S.packErrorsHeading}</b><ul>${prob.errors.map((e) => `<li>${esc(e)}</li>`).join("")}</ul></div>` : ""}
    ${prob?.warnings.length ? warningsBlock(prob.warnings) : ""}
    <h3>${S.packBundled}</h3>
    ${bundled.length ? `<div class="packlist">${bundled.map((b, i) => card(`data-bundled="${i}"`, b.title, [b.course, b.description].filter(Boolean).join(" · "))).join("")}</div>`
      : `<p class="small muted">${S.packNoneBundled}</p>`}
    ${local.length ? `<h3>${S.packLocal}</h3><div class="packlist">${local.map((p) => `<div class="packcard-wrap">${card(`data-local="${esc(p.id)}"`, p.title, [p.course?.code, S.packSavedHere].filter(Boolean).join(" · "))}<button class="small" data-remove="${esc(p.id)}">${S.packRemoveLocal}</button></div>`).join("")}</div>` : ""}
    <div class="row"><button type="button" id="newPack">${S.edNewPack}</button><span class="small muted">${S.edNewPackHint}</span></div>
    <div class="drop" id="drop">
      <label class="row"><button type="button" id="pickBtn">${S.packOpenFile}</button>
      <input type="file" id="packFile" accept=".json,application/json" multiple hidden></label>
      <span class="small muted">${S.packDropHint}</span>
    </div>`;
  $("packs").querySelectorAll("[data-bundled]").forEach((b) => b.onclick = async () => {
    if (!await openPack({ kind: "bundled", path: bundled[+b.dataset.bundled].path })) showPacks();
  });
  $("packs").querySelectorAll("[data-local]").forEach((b) => b.onclick = async () => {
    if (!await openPack({ kind: "local", id: b.dataset.local })) showPacks();
  });
  $("packs").querySelectorAll("[data-remove]").forEach((b) => b.onclick = () => { store.removeLocalPack(b.dataset.remove); showPacks(); });
  $("pickBtn").onclick = () => $("packFile").click();
  $("newPack").onclick = () => editPack(blankPack());
  $("packFile").onchange = (e) => openFiles(e.target.files);
  const drop = $("drop");
  drop.ondragover = (e) => { e.preventDefault(); drop.classList.add("over"); };
  drop.ondragleave = () => drop.classList.remove("over");
  drop.ondrop = (e) => { e.preventDefault(); drop.classList.remove("over"); openFiles(e.dataTransfer.files); };
  VIEWS.forEach((v) => { $(v).hidden = v !== "packs"; });
  $("statsBtn").hidden = $("editBtn").hidden = true;
  $("bankPanel").hidden = $("histPanel").hidden = true;
}

async function openFiles(files) {
  const { pack, missing, parseError } = await loadPackFromFiles([...files]);
  if (parseError) packProblem = { errors: [parseError], warnings: [] };
  else if (missing.length) packProblem = { errors: [S.packMissingFiles(missing.join(", "))], warnings: [] };
  else {
    const v = validatePack(pack);
    if (v.errors.length) packProblem = v;
    else if (!store.saveLocalPack(pack)) packProblem = { errors: [S.storageFull], warnings: [] };
    else if (await openPack({ kind: "local", id: pack.id })) return;
  }
  showPacks();
}

function warningsBlock(ws) {
  return `<details class="warnings"><summary>${S.packWarningsHeading(ws.length)}</summary><ul>${ws.map((w) => `<li>${esc(w)}</li>`).join("")}</ul></details>`;
}

// ---------------------------------------------------------------- setup view

function buildSetup() {
  const ph = P.exam.phases;
  const perQ = ph.reduce((t, p) => t + p.seconds, 0);
  const n = P.sets[0]?.questions.length ?? 4;
  const totalSec = P.exam.minutesPerExaminee * 60;
  const margin = totalSec - perQ * n;
  $("setup").innerHTML = `
    <h2>${S.setupWho}</h2>
    <div class="names">
      <label>${S.examinee}<input type="text" id="nameEx" autocomplete="off"></label>
      <button class="swapbtn" id="swapNames" title="${S.swapNames}" aria-label="${S.swapNames}">⇄</button>
      <label>${S.examiner}<input type="text" id="nameExr" autocomplete="off"></label>
    </div>
    <label class="row small soloopt" style="gap:6px"><input type="checkbox" id="soloBox"> <b>${S.soloOpt}</b> <span class="muted">${S.soloNote}</span></label>
    <div class="tabs" role="tablist">
      ${P.sets.length ? `<button role="tab" data-mode="sets">${S.modeSets}</button>` : ""}
      <button role="tab" data-mode="draw">${S.modeDraw}</button>
      <button role="tab" data-mode="pick">${S.modePick}</button>
    </div>
    <div id="modeSets"><div id="setgrid" class="omg"></div></div>
    <div id="modeDraw" class="roundbox" hidden>
      <div class="row small">
        <label class="row" style="gap:6px">${S.drawCount} <select id="drawN">${[2, 3, 4, 5, 6, 8].map((k) => `<option>${k}</option>`).join("")}</select></label>
        <label class="row" style="gap:6px"><input type="checkbox" id="drawWeighted"> ${S.drawWeighted}</label>
        ${P.categories.length > 1 ? `<label class="row" style="gap:6px"><input type="checkbox" id="drawSpread"> ${S.drawSpread}</label>` : ""}
      </div>
      ${P.categories.length ? `<div class="catpick small" id="drawCats">${P.categories.map((c) => `<label class="chip"><input type="checkbox" value="${esc(c.id)}"> ${esc(c.label)} <span class="muted">${P.questions.filter((q) => q.category === c.id).length}</span></label>`).join("")}</div>` : ""}
      <p class="small muted" id="drawWho"></p>
      <ol class="qpicklist" id="drawList"></ol>
      <button type="button" id="drawBtn">${S.drawAgain}</button>
    </div>
    <div id="modePick" class="roundbox" hidden>
      <div class="row small">
        <input type="text" id="pickQ" placeholder="${S.pickSearch}" aria-label="${S.pickSearch}" style="max-width:260px">
        ${P.categories.length ? `<select id="pickCat"><option value="">${S.pickAllCats}</option>${P.categories.map((c) => `<option value="${esc(c.id)}">${esc(c.label)}</option>`).join("")}</select>` : ""}
        <span class="muted" id="pickCount"></span>
        <button type="button" class="small" id="pickClear">${S.pickClear}</button>
      </div>
      <div class="qbank" id="pickList"></div>
    </div>
    <h2>${S.setupHow}</h2>
    <ol class="steps">${S.steps({
      phase0: esc(ph[0].label), phase0Time: Clock.fmt(ph[0].seconds),
      phase1: ph[1] ? esc(ph[1].label) : null, phase1Time: ph[1] ? Clock.fmt(ph[1].seconds) : null,
      n,
    }).map((s) => `<li>${s}</li>`).join("")}</ol>
    <div class="legend muted">
      <span class="row" style="gap:6px"><span class="dot ja"></span><b>${S.ja}</b>: ${S.legendJa}</span>
      <span class="row" style="gap:6px"><span class="dot delvis"></span><b>${S.delvis}</b>: ${S.legendDelvis}</span>
      <span class="row" style="gap:6px"><span class="dot nej"></span><b>${S.nej}</b>: ${S.legendNej}</span>
      <span class="row" style="gap:6px"><span class="dot unrated"></span>${S.legendUnrated}</span>
    </div>
    <p class="muted small">${S.timingNote(S.dur(perQ), S.dur(perQ * n), margin > 0 ? S.dur(margin) : "")}</p>
    ${P.warnings.length ? warningsBlock(P.warnings) : ""}
    <div class="row" id="startRow"><button class="primary" id="startBtn">${S.startRound}</button>
      <label class="row small muted" style="gap:6px"><input type="checkbox" id="beep"> ${S.beepOnPhase}</label>
      ${canRecord ? `<label class="row small muted" style="gap:6px"><input type="checkbox" id="recWant"> ${S.recWant}</label>` : ""}
      <button id="resumeBtn" hidden></button></div>
    <p class="small muted">${canRecord ? S.recWantNote : S.recUnsupported} <span id="recUsage"></span> <button class="small" id="recDeleteAll" hidden>${S.recDeleteAll}</button></p>
    ${canRecord ? `<div class="asrset small">
      <b>${S.asrHeading}</b>
      ${canTranscribe ? `<label class="row" style="gap:6px">${S.asrModel}
        <select id="asrModel">${ASR_MODELS.map((m) => `<option value="${m.id}">${esc(S.asrModelOption(m.label, Math.min(...Object.values(m.mb)), Math.max(...Object.values(m.mb))))}</option>`).join("")}</select></label>
      <label class="row" style="gap:6px">${S.asrWhen}
        <select id="asrMode"><option value="live">${S.asrModeLive}</option><option value="after">${S.asrModeAfter}</option><option value="manual">${S.asrModeManual}</option></select></label>
      <span class="muted">${S.asrNote}</span>` : `<span class="muted">${S.asrUnsupported}</span>`}
    </div>` : ""}
    ${canTranscribe ? `<div id="aiSettings"></div>` : ""}
    <details class="timing small" id="timing"${store.loadTiming(P.id) ? " open" : ""}>
      <summary><b>${S.timingHeading}</b> <span class="muted">${esc(timingSummary())}</span></summary>
      <div class="timinggrid">
        ${P.examPack.phases.map((ph) => `<label>${esc(ph.label)}<input type="text" inputmode="decimal" data-phase="${esc(ph.id)}" value="${Clock.fmt(P.exam.phases.find((x) => x.id === ph.id).seconds)}" placeholder="m:ss"><span class="muted">${S.timingCourse(Clock.fmt(ph.seconds))}</span></label>`).join("")}
        <label>${S.timingTotal}<input type="text" inputmode="decimal" id="timingTotal" value="${P.exam.minutesPerExaminee}"><span class="muted">${S.timingCourse(P.examPack.minutesPerExaminee)}</span></label>
      </div>
      <p class="muted">${S.timingNoteDevice} <span id="timingMsg" class="errtext" aria-live="polite"></span></p>
      <button type="button" class="small" id="timingReset"${store.loadTiming(P.id) ? "" : " hidden"}>${S.timingReset}</button>
    </details>
    <div class="consent" id="consent" hidden role="dialog" aria-labelledby="consentH">
      <h3 id="consentH">${S.consentHeading}</h3>
      <p id="consentText"></p>
      <p class="small" id="consentMsg" aria-live="polite"></p>
      <div class="row"><button class="primary" id="consentYes">${S.consentYes}</button><button id="consentNo">${S.consentNo}</button><button id="consentCancel">${S.consentCancel}</button></div>
    </div>`;
  $("soloBox").checked = !!prefs.solo;
  const soloUi = () => { $("nameExr").disabled = $("swapNames").disabled = $("soloBox").checked; $("nameExr").placeholder = $("soloBox").checked ? S.soloExaminer : ""; };
  $("soloBox").onchange = () => { prefs.solo = $("soloBox").checked; store.savePrefs(prefs); soloUi(); };
  soloUi();
  $("nameEx").value = prefs.examinee;
  $("nameExr").value = prefs.examiner;
  $("beep").checked = prefs.beep !== false;
  if (canRecord) $("recWant").checked = !!prefs.record;
  const savePrefs = () => {
    prefs.examinee = $("nameEx").value.trim(); prefs.examiner = $("nameExr").value.trim(); prefs.beep = $("beep").checked;
    if (canRecord) prefs.record = $("recWant").checked;
    store.savePrefs(prefs);
  };
  $("nameEx").oninput = $("nameExr").oninput = $("beep").onchange = savePrefs;
  if (canRecord) $("recWant").onchange = savePrefs;
  if (canTranscribe) {
    renderAiSettings($("aiSettings"));
    $("asrModel").value = asrModel();
    $("asrMode").value = asrMode();
    $("asrModel").onchange = () => { prefs.asrModel = $("asrModel").value; store.savePrefs(prefs); };
    $("asrMode").onchange = () => { prefs.asrMode = $("asrMode").value; store.savePrefs(prefs); };
  }
  const saveTiming = () => {
    const phases = {};
    for (const el of $("timing").querySelectorAll("[data-phase]")) {
      const sec = Clock.parseDuration(el.value);
      if (!sec || sec < 10 || sec > 3600) { $("timingMsg").textContent = S.timingInvalid; return; }
      phases[el.dataset.phase] = sec;
    }
    const minutes = Number(String($("timingTotal").value).replace(",", "."));
    if (!(minutes >= 1 && minutes <= 240)) { $("timingMsg").textContent = S.timingInvalid; return; }
    const same = P.examPack.phases.every((p) => phases[p.id] === p.seconds) && minutes === P.examPack.minutesPerExaminee;
    store.saveTiming(P.id, same ? null : { phases, minutes });
    applyTiming(); buildSetup(); renderSetup(); $("timing").open = true;
    if (session && !session.done) renderClock();
  };
  $("timing").querySelectorAll("input").forEach((el) => { el.onchange = saveTiming; });
  $("timingReset").onclick = () => { store.saveTiming(P.id, null); applyTiming(); buildSetup(); renderSetup(); };
  $("swapNames").onclick = () => { [$("nameEx").value, $("nameExr").value] = [$("nameExr").value, $("nameEx").value]; savePrefs(); };

  const begin = async (recording) => {
    // An unfinished round being replaced is discarded, and so is its audio
    if (session && !session.done) await audioStore.deleteRecord(session.record.id).catch(() => {});
    session = { record: newRecord(P, roundSource(), prefs.examinee, prefs.examiner), qi: 0, clock: Clock.newClock(), done: false };
    session.record.recording = recording ? { consentAt: new Date().toISOString(), stopped: false } : null;
    session.record.solo = !!prefs.solo;
    if (prefs.solo) { session.record.examiner = ""; grantConsent(session.record); }   // your own voice, your own data
    session.record.timing = { phases: Object.fromEntries(P.exam.phases.map((p) => [p.id, p.seconds])), minutes: P.exam.minutesPerExaminee };
    // The recording consent covered live AI follow-ups too, when they were mentioned
    if (recording && liveAiNeedsMention()) grantConsent(session.record);
    $("consent").hidden = true; $("startRow").hidden = false;
    saveSession(); renderQ(); show("run");
    if (recording) warmUp();
  };
  bindRoundBuilder();
  $("startBtn").onclick = () => {
    savePrefs();
    if (!roundSource()) return;
    if (!(canRecord && prefs.record)) return begin(false);
    if (prefs.solo) {
      // Practising alone: no one else to ask, just open the microphone
      recorder.open().then(() => begin(true), (e) => { $("consentMsg").textContent = e?.name === "NotFoundError" ? S.micMissing : S.micDenied; $("consent").hidden = false; $("startRow").hidden = true; });
      return;
    }
    // Consent first: the examiner asks, and only then is the microphone opened
    $("consentText").textContent = S.consentText(prefs.examinee) + (liveAiNeedsMention() ? " " + S.consentLiveAi(hostOf(aiConfig().baseUrl)) : "");
    $("consentMsg").textContent = "";
    $("consent").hidden = false; $("startRow").hidden = true;
    $("consentYes").focus();
  };
  $("consentYes").onclick = async () => {
    $("consentMsg").textContent = S.micAsking;
    try { await recorder.open(); }
    catch (e) { $("consentMsg").textContent = e?.name === "NotFoundError" ? S.micMissing : S.micDenied; return; }
    begin(true);
  };
  $("consentNo").onclick = () => begin(false);
  $("consentCancel").onclick = () => { $("consent").hidden = true; $("startRow").hidden = false; };
  $("resumeBtn").onclick = () => { renderQ(); show("run"); };
}

// ---------------------------------------------------------------- editor

function editPack(pack) {
  openEditor(pack);
  VIEWS.forEach((v) => { $(v).hidden = v !== "editor"; });
  $("bankPanel").hidden = $("histPanel").hidden = true;
  window.scrollTo({ top: 0 });
}

// ---------------------------------------------------------------- statistics

let statsWho = "";

/** A stacked bar of traffic lights. Counts are always written out too: colour never carries meaning alone. */
function lightBar(c, { tall = false } = {}) {
  const total = c.g + c.y + c.r + c.none;
  if (!total) return `<span class="lbar empty"></span>`;
  const seg = (k, n) => n ? `<i class="seg-${k}" style="flex-grow:${n}" title="${esc(S.statLight[k])}: ${n}"></i>` : "";
  return `<span class="lbar${tall ? " tall" : ""}" role="img" aria-label="${esc(S.statCounts(c))}">${seg("r", c.r)}${seg("y", c.y)}${seg("g", c.g)}${seg("none", c.none)}</span>`;
}

function renderStats() {
  const people = examinees(history);
  if (statsWho && !people.some((p) => p.name.toLowerCase() === statsWho.toLowerCase())) statsWho = "";
  const st = computeStats(P, history, { examinee: statsWho });
  const pct = (n, d) => (d ? Math.round((n / d) * 100) : 0);
  const legend = `<div class="statlegend small">${["r", "y", "g", "none"].map((k) => `<span><i class="sw seg-${k}"></i>${S.statLight[k]}</span>`).join("")}</div>`;
  const dots = (ls) => ls.slice(0, 8).map((l) => `<i class="qdot seg-${l}" title="${esc(S.statLight[l])}"></i>`).join("");
  $("stats").innerHTML = `
    <div class="row" style="justify-content:space-between">
      <h2>${S.statsHeading}</h2>
      <div class="row">
        <label class="row small" style="gap:6px">${S.statsWho}
          <select id="statsWho"><option value="">${S.statsEveryone}</option>${people.map((p) => `<option value="${esc(p.name)}">${esc(p.name)} (${p.rounds})</option>`).join("")}</select></label>
        <button id="statsBack">${S.backToStart}</button>
      </div>
    </div>
    ${!st.rounds ? `<p class="muted">${S.statsNone}</p>` : `
    <div class="kpis">
      <div class="kpi"><b>${st.rounds}</b><span>${S.statRounds}</span></div>
      <div class="kpi"><b>${st.lights.asked}</b><span>${S.statAnswered}</span></div>
      <div class="kpi"><b>${pct(st.lights.g, st.lights.asked)} %</b><span>${S.statGreenShare}</span></div>
      <div class="kpi"><b>${st.neverAsked}</b><span>${S.statNever(P.questions.length)}</span></div>
    </div>
    ${statsWho ? `<div><button class="primary" id="statsPractice">${S.statsPractice(statsWho)}</button></div>` : ""}
    <div><h3>${S.statOverall}</h3>${legend}<div class="statrow">${lightBar(st.lights, { tall: true })}<span class="small num">${esc(S.statCounts(st.lights))}</span></div></div>
    <div><h3>${S.statTimeline}</h3>
      <div class="timeline">${st.timeline.map((t) => `<div class="tcol" title="${esc(`${new Date(t.at).toLocaleDateString("sv-SE")} · ${t.name ?? ""}${statsWho ? "" : ` · ${t.examinee ?? ""}`} · ${S.statCounts(t)}`)}">
        <span class="tstack">${["r", "y", "g", "none"].map((k) => t[k] ? `<i class="seg-${k}" style="flex-grow:${t[k]}"></i>` : "").join("")}</span>
        <span class="small muted">${new Date(t.at).toLocaleDateString("sv-SE", { day: "numeric", month: "numeric" })}</span></div>`).join("")}</div></div>
    ${st.categories.length ? `<div><h3>${S.statByCategory}</h3>${st.categories.map((c) => `<div class="statrow"><span class="small">${esc(c.label)}</span>${lightBar(c)}<span class="small num">${esc(S.statCounts(c))}</span></div>`).join("")}</div>` : ""}
    ${st.criteria.length ? `<div><h3>${S.statCriteria}</h3>${st.criteria.map((x) => `<div class="meter"><span class="small">${esc(x.c.text)} <span class="crit">${esc((x.c.codes ?? x.c.levels).join(" · "))}</span></span><span class="track"><i style="width:${pct(x.score, x.rated)}%"></i></span><span class="small num">${pct(x.score, x.rated)} %</span></div>`).join("")}</div>` : ""}
    ${st.sources.length ? `<div><h3>${S.statSources}</h3><ol class="small statsources">${st.sources.slice(0, 8).map((s) => `<li><b>${esc(s.source)}</b> <span class="muted">${S.points(s.count)}</span></li>`).join("")}</ol></div>` : ""}
    <div><h3>${S.statQuestions}</h3><p class="small muted">${S.statQuestionsNote}</p>
      <div class="tbl"><table><thead><tr><th>${S.tableQ}</th><th>${S.statCat}</th><th>${S.statRecent}</th></tr></thead><tbody>
      ${st.questions.map((x) => `<tr><td>${esc(x.q.text.length > 100 ? x.q.text.slice(0, 98) + "…" : x.q.text)}</td><td class="small muted">${esc(catLabel(x.q.category))}</td><td class="qdots" aria-label="${esc(x.lights.map((l) => S.statLight[l]).join(", "))}">${dots(x.lights)}</td></tr>`).join("")}
      </tbody></table></div></div>`}`;
  $("statsWho").value = statsWho;
  $("statsWho").onchange = () => { statsWho = $("statsWho").value; renderStats(); };
  $("statsBack").onclick = () => show("setup");
  $("statsPractice")?.addEventListener("click", () => {
    // Practise what did not stick: a weighted draw for this person
    prefs.examinee = statsWho; store.savePrefs(prefs);
    roundMode = "draw"; drawOpts = { ...drawOpts, weighted: true }; drawn = [];
    buildSetup(); show("setup");
  });
}

// ---------------------------------------------------------------- round builder

/** What the start button will start: a set id, or a bank round. Null when empty. */
function roundSource() {
  if (roundMode === "sets") return selSet;
  const ids = roundMode === "draw" ? drawn : picked;
  if (!ids.length) return null;
  return { questionIds: ids, name: roundMode === "draw" ? S.roundDrawn : S.roundPicked, kind: roundMode };
}

/** History to weigh by: the examinee's own rounds when there are any, else everyone's. */
function historyFor(name) {
  const own = name && history.some((r) => String(r.examinee ?? "").trim().toLowerCase() === name.trim().toLowerCase());
  return { examinee: own ? name : "", own };
}

function redraw(keep = []) {
  const who = historyFor($("nameEx")?.value ?? prefs.examinee);
  const fresh = drawQuestions(P, {
    n: drawOpts.n - keep.length, categories: drawOpts.categories, weighted: drawOpts.weighted, spread: drawOpts.spread,
    history, examinee: who.examinee, exclude: keep,
  });
  drawn = [...keep, ...fresh];
}

const reasonText = (h) => S.reason[reasonOf(h)];
const catLabel = (id) => P.categories.find((c) => c.id === id)?.label ?? "";

function renderDraw() {
  const name = $("nameEx").value.trim();
  const who = historyFor(name);
  const hist = questionHistory(history, { examinee: who.examinee });
  $("drawWho").textContent = !drawOpts.weighted ? S.drawEven : who.own ? S.drawFor(name) : history.length ? S.drawAll : S.drawNoHistory;
  $("drawList").innerHTML = drawn.map((id, i) => {
    const q = P.byQ.get(id), h = hist.get(id);
    return `<li><span>${esc(q.text.length > 120 ? q.text.slice(0, 118) + "…" : q.text)}
      <span class="small muted">${q.category ? `${esc(catLabel(q.category))} · ` : ""}${drawOpts.weighted ? esc(reasonText(h)) : ""}</span></span>
      <button type="button" class="small" data-swap="${i}" title="${S.drawSwapHint}">${S.drawSwap}</button></li>`;
  }).join("") || `<p class="muted small">${S.drawEmpty}</p>`;
  $("drawList").querySelectorAll("[data-swap]").forEach((b) => b.onclick = () => {
    const i = +b.dataset.swap;
    const keep = drawn.filter((_, j) => j !== i);
    const [one] = drawQuestions(P, { n: 1, categories: drawOpts.categories, weighted: drawOpts.weighted, spread: false, history, examinee: who.examinee, exclude: drawn });
    if (one) { drawn = [...keep.slice(0, i), one, ...keep.slice(i)]; renderDraw(); }
  });
  $("startBtn").disabled = !roundSource();
}

function renderPick() {
  const term = ($("pickQ").value || "").trim().toLowerCase();
  const cat = $("pickCat")?.value ?? "";
  const hist = questionHistory(history, { examinee: historyFor($("nameEx").value.trim()).examinee });
  const match = (q) => (!cat || q.category === cat) && (!term || [q.text, q.part, q.objectives].join(" ").toLowerCase().includes(term));
  const groups = P.categories.length ? P.categories.map((c) => ({ id: c.id, label: c.label })).concat([{ id: undefined, label: S.pickNoCat }]) : [{ id: null, label: "" }];
  $("pickList").innerHTML = groups.map((g) => {
    const qs = P.questions.filter((q) => (g.id === null || (g.id === undefined ? !q.category : q.category === g.id)) && match(q));
    if (!qs.length) return "";
    return `${g.label ? `<h3>${esc(g.label)} <span class="muted">(${qs.length})</span></h3>` : ""}` + qs.map((q) => {
      const n = picked.indexOf(q.id) + 1, h = hist.get(q.id);
      const dot = h ? `<span class="dot ${{ r: "nej", y: "delvis", g: "ja" }[h.last.light] ?? "unrated"}" title="${esc(reasonText(h))}"></span>` : "";
      return `<label class="qrow${n ? " on" : ""}"><input type="checkbox" value="${esc(q.id)}"${n ? " checked" : ""}><span class="qnum">${n || ""}</span><span>${esc(q.text)}</span>${dot}</label>`;
    }).join("");
  }).join("") || `<p class="muted small">${S.bankNone}</p>`;
  $("pickList").querySelectorAll("input[type=checkbox]").forEach((c) => c.onchange = () => {
    picked = c.checked ? [...picked, c.value] : picked.filter((x) => x !== c.value);
    renderPick();
  });
  $("pickCount").textContent = S.pickCount(picked.length);
  $("startBtn").disabled = !roundSource();
}

function bindRoundBuilder() {
  document.querySelectorAll(".tabs [data-mode]").forEach((b) => b.onclick = () => {
    roundMode = b.dataset.mode; prefs.roundMode = roundMode; store.savePrefs(prefs); renderSetup();
  });
  $("drawN").value = String(drawOpts.n);
  $("drawWeighted").checked = drawOpts.weighted;
  if ($("drawSpread")) $("drawSpread").checked = drawOpts.spread;
  $("drawCats")?.querySelectorAll("input").forEach((c) => { c.checked = !drawOpts.categories || drawOpts.categories.includes(c.value); });
  const readOpts = () => {
    const cats = [...($("drawCats")?.querySelectorAll("input:checked") ?? [])].map((c) => c.value);
    const all = $("drawCats") ? $("drawCats").querySelectorAll("input").length : 0;
    drawOpts = { n: +$("drawN").value, weighted: $("drawWeighted").checked, spread: $("drawSpread")?.checked ?? false, categories: cats.length === all ? null : cats };
    redraw(); renderDraw();
  };
  $("drawN").onchange = $("drawWeighted").onchange = readOpts;
  if ($("drawSpread")) $("drawSpread").onchange = readOpts;
  $("drawCats")?.querySelectorAll("input").forEach((c) => c.onchange = readOpts);
  $("drawBtn").onclick = () => { redraw(); renderDraw(); };
  $("pickQ").oninput = renderPick;
  if ($("pickCat")) $("pickCat").onchange = renderPick;
  $("pickClear").onclick = () => { picked = []; renderPick(); };
  // A new examinee name changes whose history the draw follows
  $("nameEx").addEventListener("change", () => { if (roundMode === "draw") { redraw(); renderDraw(); } else if (roundMode === "pick") renderPick(); });
}

/** Apply this device's timing overrides for the pack, if any. */
function applyTiming() {
  const o = store.loadTiming(P.id);
  const base = P.examPack;
  P.exam = {
    ...base,
    phases: base.phases.map((ph) => ({ ...ph, seconds: o?.phases?.[ph.id] ?? ph.seconds })),
    minutesPerExaminee: o?.minutes ?? base.minutesPerExaminee,
  };
}

/** "Svar 2:30 · Följdfråga 1:00 · 15 min" */
function timingSummary() {
  return [...P.exam.phases.map((p) => `${p.label} ${Clock.fmt(p.seconds)}`), `${P.exam.minutesPerExaminee} min`].join(" · ") +
    (store.loadTiming(P.id) ? ` · ${S.timingChanged}` : "");
}

/** Live follow-ups will send transcripts to a non-local host during the round. */
function liveAiNeedsMention() {
  const cfg = aiConfig();
  return canTranscribe && liveProbesOn() && asrMode() === "live" && !!cfg && !isLocalUrl(cfg.baseUrl);
}

/** "3 inspelningar på den här enheten, 1,2 MB." plus a delete-all button. */
async function renderRecUsage() {
  if (!canRecord || !$("recUsage")) return;
  let u;
  try { u = await audioStore.usage(P.id); } catch { return; }
  $("recUsage").textContent = u.count ? S.recUsage(u.count, (u.bytes / 1e6).toFixed(u.bytes < 1e6 ? 2 : 1).replace(".", ",")) : "";
  const del = $("recDeleteAll");
  del.hidden = !u.count;
  del.textContent = S.recDeleteAll; delete del.dataset.arm;
  del.onclick = async () => {
    if (!del.dataset.arm) {
      del.dataset.arm = "1"; del.textContent = S.recDeleteAllConfirm;
      setTimeout(() => { if (del.dataset.arm) { delete del.dataset.arm; del.textContent = S.recDeleteAll; } }, 4000);
      return;
    }
    await audioStore.deletePack(P.id);
    renderRecUsage();
  };
}

function renderSetup() {
  document.querySelectorAll(".tabs [data-mode]").forEach((b) => { b.setAttribute("aria-selected", String(b.dataset.mode === roundMode)); b.classList.toggle("sel", b.dataset.mode === roundMode); });
  $("modeSets").hidden = roundMode !== "sets";
  $("modeDraw").hidden = roundMode !== "draw";
  $("modePick").hidden = roundMode !== "pick";
  if (roundMode === "draw") { if (!drawn.length) redraw(); renderDraw(); }
  if (roundMode === "pick") renderPick();
  $("startBtn").disabled = !roundSource();
  const groups = P.setGroups.length ? P.setGroups : [{ id: undefined, label: "" }];
  // newest group first, as in the prototype
  $("setgrid").innerHTML = [...groups].reverse().map((g) => {
    const sets = P.sets.filter((s) => s.group === g.id || (g.id === undefined));
    if (!sets.length) return "";
    return (g.label ? `<h3>${esc(g.label)}</h3>` : "") + `<div class="setgrid">` + sets.map((s) => {
      const done = history.filter((h) => h.setId === s.id).length;
      return `<button class="setcard${s.id === selSet ? " sel" : ""}" data-set="${esc(s.id)}" aria-pressed="${s.id === selSet}"><b>${esc(s.name)}${done ? ` <span class="pill n">${S.ranTimes(done)}</span>` : ""}</b><span class="small muted">${esc(s.focus ?? "")}</span></button>`;
    }).join("") + `</div>`;
  }).join("");
  $("setgrid").querySelectorAll("[data-set]").forEach((b) => b.onclick = () => { selSet = b.dataset.set; renderSetup(); });
  const inProgress = session && !session.done;
  $("resumeBtn").hidden = !inProgress;
  if (inProgress) $("resumeBtn").textContent = S.resume(session.record.setName, session.qi + 1);
  renderHistory();
  renderBank();
  renderRecUsage();
}

// ---------------------------------------------------------------- history

function renderHistory() {
  const panel = $("histPanel");
  panel.innerHTML = `
    <div class="row" style="justify-content:space-between">
      <h2>${S.histHeading}</h2>
      <div class="row">
        <button id="copyAll">${S.copyAll}</button>
        <button id="histExport">${S.histExport}</button>
        <button id="histImportBtn">${S.histImport}</button><input type="file" id="histImport" accept=".json,application/json" hidden>
        <button id="clearHist">${S.histClear}</button>
      </div>
    </div>
    <p class="small muted">${S.histIntro}</p>
    <span class="small muted" id="histMsg" aria-live="polite"></span>
    <div class="hist">${history.slice().reverse().map((r, i) => {
      const sum = summarize(P, r);
      return `<details${i === 0 ? " open" : ""}><summary>${esc(r.examinee || S.examineeShort)}, ${esc(r.setName)} <span class="small muted">· ${esc(when(r.finishedAt ?? r.startedAt))}</span> ${lightPills(sum)}</summary>
        <pre class="copy">${esc(exportText(P, r, sum, S))}</pre>
        <div class="row" style="margin-top:8px"><button data-copy="${esc(r.id)}">${S.copy}</button><button data-open="${esc(r.id)}">${S.histOpen}</button></div></details>`;
    }).join("")}</div>`;
  // The panel is shown on the setup view only when there is history
  panel.hidden = !history.length || $("setup").hidden;
  const rec = (id) => history.find((h) => h.id === id);
  panel.querySelectorAll("[data-copy]").forEach((b) => b.onclick = () => {
    const r = rec(b.dataset.copy);
    copy(exportText(P, r, summarize(P, r), S), $("histMsg"), b.closest("details").querySelector("pre"));
  });
  panel.querySelectorAll("[data-open]").forEach((b) => b.onclick = () => { renderSummary(rec(b.dataset.open), true); show("summary"); });
  $("copyAll").onclick = () => copy(history.map((r) => exportText(P, r, summarize(P, r), S)).join("\n\n---\n\n"), $("histMsg"), null);
  $("histExport").onclick = () => download(`${P.id}-historik.json`, { format: "oralexam-history", version: 1, packId: P.id, records: history });
  $("histImportBtn").onclick = () => $("histImport").click();
  $("histImport").onchange = async (e) => {
    try {
      const data = JSON.parse(await e.target.files[0].text());
      const { history: merged, added } = mergeHistory(history, Array.isArray(data) ? data : data.records ?? [], P.id);
      history = merged; saveHistory(); renderSetup();
      $("histMsg").textContent = S.histImported(added);
    } catch { $("histMsg").textContent = S.histImportFailed; }
  };
  const clear = $("clearHist");
  clear.onclick = () => {
    if (clear.dataset.arm) {
      // The rounds' recordings go with them
      Promise.all(history.map((r) => audioStore.deleteRecord(r.id).catch(() => {}))).then(renderRecUsage);
      history = []; saveHistory(); show("setup"); return;
    }
    clear.dataset.arm = "1"; clear.textContent = S.histClearConfirm;
    setTimeout(() => { if (clear.isConnected) { delete clear.dataset.arm; clear.textContent = S.histClear; } }, 4000);
  };
}

function lightPills(sum) {
  return sum.perQuestion.map((p) => {
    const cls = p.light || "n";
    return `<span class="pill ${cls}" style="padding:0 6px">${p.a.pass ? "P" : (S.lightName[p.light] && p.light ? S.lightName[p.light] : "–")}</span>`;
  }).join(" ");
}

const when = (iso) => new Date(iso).toLocaleString("sv-SE", { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

// ---------------------------------------------------------------- term bank

function termCard(id) {
  const t = P.byTerm.get(id);
  if (!t) return "";
  const warn = t.verified === false && !/⚠/.test(t.source) ? `<span class="warn" title="${S.unverified}">⚠</span>` : "";
  return `<details class="bd"><summary>${esc(t.term)}</summary>
    <div class="def">${esc(t.definition)}</div>
    ${t.scenario ? `<div class="scen"><b>${S.scenario}${t.scenarioIsOwn ? ` · ${S.ownExample}` : ""}</b><br>${esc(t.scenario)}</div>` : ""}
    <div class="bsrc">${warn}${S.source}: ${esc(t.source)}</div></details>`;
}

function buildBank() {
  $("bankPanel").innerHTML = `
    <div class="row" style="justify-content:space-between">
      <h2>${S.bankHeading}</h2>
      <input type="text" id="bankQ" placeholder="${S.bankSearch}" style="max-width:260px" aria-label="${S.bankSearch}">
    </div>
    <p class="small muted">${esc(P.termsNote ?? "")} ${S.bankWarn}</p>
    <div id="bank"></div>`;
  $("bankQ").oninput = renderBank;
  $("bankPanel").hidden = !(P.terms ?? []).length;
}

function renderBank() {
  if (!(P.terms ?? []).length) { $("bankPanel").hidden = true; return; }
  const q = ($("bankQ").value || "").trim().toLowerCase();
  const hit = (t) => !q || [t.term, t.definition, t.scenario, t.source].join(" ").toLowerCase().includes(q);
  $("bank").innerHTML = P.termCategories.map((c) => {
    const ts = P.terms.filter((t) => (t.category || "") === c && hit(t));
    return ts.length ? `${c ? `<h3>${esc(c)} <span class="small muted">(${ts.length})</span></h3>` : ""}<div class="bankgrid">${ts.map((t) => termCard(t.id)).join("")}</div>` : "";
  }).join("") || `<p class="muted">${S.bankNone}</p>`;
}

// ---------------------------------------------------------------- run view

function buildRun() {
  $("run").innerHTML = `
    <div class="clock" id="clock">
      <span class="phase" id="phase"></span>
      <span class="big" id="phaseTime"></span>
      <span class="total small muted">${S.totalLeft}<br><b id="totalTime"></b></span>
      <div class="bar"><i id="bar"></i></div>
      <div class="row clockbtns">
        <button class="primary" id="playBtn"></button>
        <button id="skipPhase"></button>
        <span class="recind small" id="recInd" hidden aria-live="polite"></span>
        <button class="small spk" id="spkBtn" hidden aria-pressed="false" title="${S.spkHint}">${S.spkExaminer}</button>
        <button class="small" id="recStop" hidden>${S.recStop}</button>
        <span class="small muted" id="asrInd" hidden aria-live="polite"></span>
        <span class="muted small" id="qcount"></span>
      </div>
    </div>
    <div class="panel" style="margin-top:14px">
      <div class="roles">
        <label>${S.examineeShort}<input type="text" id="runEx" autocomplete="off"></label>
        <button class="swapbtn" id="runSwap" title="${S.swapNames}" aria-label="${S.swapNames}">⇄</button>
        <label>${S.examinerShort}<input type="text" id="runExr" autocomplete="off"></label>
      </div>
    </div>
    <div class="panel" style="margin-top:14px">
      <div class="qhead"><span class="tag" id="qdel"></span><span class="tag" id="qlm"></span></div>
      <p class="qtext" id="qtext"></p>
      <div id="followBox"><h3>${S.followupsHeading}</h3><ul class="follow" id="qfollow"></ul></div>
      ${P.generalFollowups.length ? `<div class="genfollow"><h3>${S.generalFollowupsHeading}</h3><ul class="follow small">${P.generalFollowups.map((f) => `<li>${esc(f)}</li>`).join("")}</ul></div>` : ""}
    </div>
    <div class="panel" style="margin-top:14px" id="livePanel" hidden>
      <h3>${S.liveHeading}</h3>
      <div class="txbody live" id="liveText"></div>
    </div>
    <div class="panel probes" style="margin-top:14px" id="probePanel" hidden>
      <div class="row" style="justify-content:space-between">
        <h3>${S.probeHeading}</h3>
        <div class="row"><label class="row small muted" style="gap:6px"><input type="checkbox" id="probeChime"> ${S.probeChime}</label>
        <button class="small" id="probeNow">${S.probeNow}</button></div>
      </div>
      <p class="small muted" id="probeStatus" aria-live="polite"></p>
      <div class="consent" id="probeConsent" hidden></div>
      <div id="probeList"></div>
      <p class="small muted" id="probeVoice" hidden>${S.noVoiceHelp}</p>
    </div>
    <div class="panel" style="margin-top:14px" id="clipsPanel" hidden>
      <h3>${S.clipsHeading}</h3>
      <p class="small muted">${S.clipsIntro}</p>
      <div class="clips" id="qclips"></div>
      <div><button id="clipFinish" hidden>${S.clipFinishNow}</button></div>
    </div>
    <div class="two" style="margin-top:14px">
      <div class="panel">
        <h3>${S.listenHeading}</h3>
        <div class="checks" id="qlisten"></div>
        <label class="passrow" id="passLbl"><input type="checkbox" id="passBox"><b>${S.saidPass}</b></label>
      </div>
      <div class="panel">
        <h3>${S.criteriaHeading(esc(P.exam.name ?? ""))}</h3>
        <div class="checks" id="qcrit"></div>
      </div>
    </div>
    <div class="panel" style="margin-top:14px" id="termsPanel">
      <h3>${S.termsHeading}</h3>
      <p class="small muted">${S.termsIntro}</p>
      <div class="begs" id="qterms"></div>
    </div>
    <div class="panel" style="margin-top:14px">
      <h3>${S.lightHeading} <span class="muted small" id="lightByAi" hidden>${S.lightByAi}</span></h3>
      <div class="lights">
        <label class="light g"><input type="radio" name="light" id="lg" value="g"><span class="dot"></span>${S.lightG}</label>
        <label class="light y"><input type="radio" name="light" id="ly" value="y"><span class="dot"></span>${S.lightY}</label>
        <label class="light r"><input type="radio" name="light" id="lr" value="r"><span class="dot"></span>${S.lightR}</label>
      </div>
      <div class="airun" id="aiRunBox" hidden>
        <div class="row"><button id="aiEval">${S.aiEval}</button><span class="small muted" id="aiEvalMsg" aria-live="polite"></span></div>
        <div class="consent" id="aiRunConsent" hidden></div>
        <div id="aiRunResult"></div>
      </div>
      <label for="note" class="small muted">${S.noteLabel}</label>
      <textarea id="note" placeholder="${S.notePlaceholder}"></textarea>
      <div class="nav">
        <button id="prevQ">${S.prevQ}</button>
        <div class="row"><button id="toStart">${S.toStart}</button><button class="primary" id="nextQ"></button></div>
      </div>
    </div>`;

  const ans = () => session.record.answers[session.record.questionIds[session.qi]];
  $("playBtn").onclick = () => {
    if (soloReadFirst()) return;
    const c = session.clock, now = Date.now();
    if (Clock.isRunning(c)) { Clock.pause(c, now); releaseWake(); recorder.pause(); }
    else { Clock.start(c, now); wake(); audio(); recStartOrResume(); }
    renderClock(); renderRecInd(); renderClips(); saveSession();
  };
  $("clipFinish").onclick = async () => { await endClip(); renderClips(); };
  $("skipPhase").onclick = () => {
    const c = session.clock, last = P.exam.phases.length - 1;
    const moved = c.phase < last;
    Clock.goToPhase(c, Math.min(c.phase + 1, last), Date.now());
    recorder.mark(P.exam.phases[c.phase].id);
    if (moved && session.record.solo) soloFollowup();
    renderClock(); saveSession();
  };
  // Examiner speaking: click to toggle, or hold while talking
  let spkDown = 0, spkWasOn = false;
  const spkSet = (on) => {
    recorder.setSpeaker(on ? "examiner" : "examinee");
    $("spkBtn").setAttribute("aria-pressed", String(on));
    $("spkBtn").classList.toggle("on", on);
  };
  const spkOn = () => $("spkBtn").getAttribute("aria-pressed") === "true";
  $("spkBtn").onpointerdown = () => { spkWasOn = spkOn(); spkDown = performance.now(); if (!spkWasOn) spkSet(true); };
  $("spkBtn").onpointerup = () => {
    if (spkWasOn) spkSet(false);                                   // second click turns it off
    else if (performance.now() - spkDown > 500) spkSet(false);     // held: off on release
    spkDown = 0;
  };
  $("spkBtn").onclick = (e) => { if (e.detail === 0) spkSet(!spkOn()); };  // keyboard
  $("probeNow").onclick = () => runProbe(true);
  $("probeChime").checked = prefs.probeChime !== false;
  $("probeChime").onchange = () => { prefs.probeChime = $("probeChime").checked; store.savePrefs(prefs); };
  $("aiEval").onclick = () => evaluateCurrent();
  $("recStop").onclick = async () => {
    session.record.recording.stopped = true;
    saveSession();
    await endClip(); recorder.close();
    renderRecInd(); renderClips();
  };
  $("passBox").onchange = (e) => {
    const a = ans(); a.pass = e.target.checked;
    if (a.pass && !a.light) a.light = "r";
    renderQ(); saveSession();
  };
  ["g", "y", "r"].forEach((c) => $("l" + c).onchange = () => { ans().light = c; delete ans().lightByAi; renderLights(); saveSession(); });
  $("note").oninput = (e) => { ans().note = e.target.value; saveSession(); };
  $("runEx").oninput = (e) => { session.record.examinee = e.target.value; renderRoles(); saveSession(); };
  $("runExr").oninput = (e) => { session.record.examiner = e.target.value; saveSession(); };
  $("runSwap").onclick = () => { const r = session.record; [r.examinee, r.examiner] = [r.examiner, r.examinee]; renderRoles(); saveSession(); };
  $("prevQ").onclick = () => gotoQ(session.qi - 1);
  $("toStart").onclick = async () => {
    Clock.pause(session.clock, Date.now()); releaseWake(); saveSession();
    await endClip(); recorder.close();
    show("setup");
  };
  $("nextQ").onclick = () => {
    if (session.qi < session.record.questionIds.length - 1) return gotoQ(session.qi + 1);
    finishRound();
  };
}

async function gotoQ(i) {
  Clock.resetForQuestion(session.clock, Date.now());
  releaseWake();
  speechSynthesis?.cancel?.();
  const from = curQid();
  await endClip();
  if (session.record.solo && i > session.qi) evaluateQuestion(from, { quiet: true, setLight: true });
  session.qi = i;
  renderQ(); saveSession();
  window.scrollTo({ top: 0 });
}

async function finishRound() {
  Clock.pause(session.clock, Date.now());
  releaseWake();
  speechSynthesis?.cancel?.();
  const last = curQid();
  await endClip(); recorder.close();
  if (session.record.solo) evaluateQuestion(last, { quiet: true, setLight: true });
  session.done = true;
  session.record.finishedAt = new Date().toISOString();
  const rec = structuredClone(session.record);
  const at = history.findIndex((h) => h.id === rec.id);
  if (at >= 0) history[at] = rec; else history.push(rec);
  saveHistory(); saveSession();
  renderSummary(session.record, false);
  show("summary");
}

function renderRoles() {
  const r = session.record;
  $("runEx").value = r.examinee; $("runExr").value = r.examiner;
  $("qcount").textContent = S.qcount(r.setName, session.qi + 1, r.questionIds.length, r.examinee || S.examineeShort.toLowerCase());
}

function sourceLine(item) {
  const warn = item.verified === false && !/⚠/.test(item.source ?? "") ? `<span class="warn" title="${S.unverified}">⚠</span>` : "";
  return `${warn}${esc(item.source ?? "")}`;
}

function triRow(kind, id, text, subHtml, val, isCrit) {
  return `<div class="tri ${val || ""}" id="row-${kind}-${esc(id)}"><span>${esc(text)}${isCrit ? `<span class="crit">${subHtml}</span>` : `<span class="src">${subHtml}</span>`}</span>` +
    `<span class="seg" role="group" aria-label="${S.rating}">` +
    RATINGS.map((v) => `<button type="button" class="${v}" data-kind="${kind}" data-id="${esc(id)}" data-v="${v}" aria-pressed="${val === v}">${S[v]}</button>`).join("") +
    `</span></div>`;
}

function bindTri(container, map) {
  container.querySelectorAll(".seg button").forEach((b) => b.onclick = () => {
    const id = b.dataset.id, v = b.dataset.v;
    if (map[id] === v) delete map[id]; else map[id] = v;  // tap again to clear
    const row = b.closest(".tri");
    row.className = "tri " + (map[id] || "");
    row.querySelectorAll("button").forEach((x) => x.setAttribute("aria-pressed", x.dataset.v === map[id]));
    saveSession();
  });
}

function renderQ() {
  const qid = session.record.questionIds[session.qi];
  const q = P.byQ.get(qid), a = session.record.answers[qid];
  renderRoles();
  $("qdel").textContent = q.part ?? ""; $("qlm").textContent = q.objectives ?? "";
  $("qtext").textContent = q.text;
  const fu = q.followups ?? [];
  $("followBox").hidden = !fu.length;
  $("qfollow").innerHTML = fu.map((f) => `<li>${esc(f.text)}</li>`).join("");

  $("qlisten").innerHTML = q.listenFor.map((l) => triRow("l", l.id, l.text, sourceLine(l), a.listen[l.id], false)).join("");
  bindTri($("qlisten"), a.listen);
  $("qcrit").innerHTML = P.criteria.map((c) => triRow("c", c.id, c.text, esc((c.codes ?? c.levels).join(" · ")), a.criteria[c.id], true)).join("");
  bindTri($("qcrit"), a.criteria);

  const qt = (q.terms ?? []).filter((t) => P.byTerm.has(t));
  $("termsPanel").hidden = !qt.length;
  $("qterms").innerHTML = qt.map((t) => `<div class="beg${a.terms[t] ? " on" : ""}"><button type="button" class="tick" data-t="${esc(t)}" aria-pressed="${!!a.terms[t]}" aria-label="${esc(S.used(P.byTerm.get(t).term))}">${a.terms[t] ? "✓" : ""}</button>${termCard(t)}</div>`).join("");
  $("qterms").querySelectorAll("button.tick").forEach((b) => b.onclick = () => {
    const t = b.dataset.t;
    if (a.terms[t]) delete a.terms[t]; else a.terms[t] = true;
    b.parentElement.classList.toggle("on", !!a.terms[t]);
    b.textContent = a.terms[t] ? "✓" : ""; b.setAttribute("aria-pressed", !!a.terms[t]);
    saveSession();
  });

  $("passBox").checked = a.pass; $("passLbl").classList.toggle("on", a.pass);
  renderLights();
  $("note").value = a.note;
  $("prevQ").disabled = session.qi === 0;
  $("nextQ").textContent = session.qi === session.record.questionIds.length - 1 ? S.toSummary : S.nextQ;
  renderClock();
  renderRecInd();
  renderClips();
  renderProbes();
  renderAiRun();
}

function renderLights() {
  const a = session.record.answers[session.record.questionIds[session.qi]];
  ["g", "y", "r"].forEach((c) => { const el = $("l" + c); el.checked = a.light === c; el.parentElement.classList.toggle("on", a.light === c); });
  $("lightByAi").hidden = !(a.lightByAi && a.light);
}

// ---------------------------------------------------------------- clock

const totalSec = () => P.exam.minutesPerExaminee * 60;

function renderClock() {
  if (!session || !$("phaseTime")) return;
  const phases = P.exam.phases;
  const r = Clock.read(session.clock, phases, totalSec(), Date.now());
  const last = phases.length - 1;
  const label = phases[r.phase].label, over = r.phase === last && r.phaseFraction >= 1;
  $("phase").textContent = over ? S.timeUp(label) : label;
  $("phase").classList.toggle("over", over);
  $("phaseTime").textContent = Clock.fmt(r.phaseLeft); $("phaseTime").classList.toggle("over", over);
  $("totalTime").textContent = Clock.fmt(r.totalLeft);
  $("bar").style.width = r.phaseFraction * 100 + "%";
  const fresh = r.phase === 0 && r.phaseFraction === 0;
  $("playBtn").textContent = r.running ? S.pause : fresh ? S.start : S.resumeClock;
  $("skipPhase").hidden = last === 0;
  $("skipPhase").textContent = r.phase < last ? S.skipTo(phases[r.phase + 1].label) : S.restartPhase(phases[last].label);
  $("qfollow").classList.toggle("dim", r.phase === 0 && last > 0);
}

let lastSave = 0;
setInterval(() => {
  if (!session || !P || !Clock.isRunning(session.clock)) return;
  const now = Date.now();
  const ev = Clock.tick(session.clock, P.exam.phases, totalSec(), now);
  if (ev.length) beep();
  if (ev.includes("phaseEnd") && session.record.solo) soloFollowup();
  // Date the mark back to the real rollover: the new phase has already run for phaseMs
  if (ev.includes("phaseEnd")) recorder.mark(P.exam.phases[session.clock.phase].id, performance.now() - session.clock.phaseMs);
  if (!$("run").hidden) renderClock();
  if (ev.length || now - lastSave > 2000) { saveSession(); lastSave = now; }
}, 250);

// Save on leaving, so a reload loses at most the running second
addEventListener("pagehide", () => saveSession());
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && session && Clock.isRunning(session.clock)) wake();
});

let ac;
function audio() { try { ac ??= new (window.AudioContext || window.webkitAudioContext)(); } catch { /* no audio */ } }
function beep() {
  if (prefs.beep === false) return;
  try {
    audio();
    const o = ac.createOscillator(), g = ac.createGain();
    o.frequency.value = 880; g.gain.value = 0.15;
    o.connect(g); g.connect(ac.destination);
    o.start(); o.stop(ac.currentTime + 0.25);
  } catch { /* no audio */ }
}

/** Two soft rising notes: a follow-up suggestion arrived (different from the phase beep). */
function chime() {
  try {
    audio();
    [660, 880].forEach((f, i) => {
      const o = ac.createOscillator(), g = ac.createGain(), t = ac.currentTime + i * 0.12;
      o.frequency.value = f; g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(0.08, t + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.25);
      o.connect(g); g.connect(ac.destination); o.start(t); o.stop(t + 0.26);
    });
  } catch { /* no audio */ }
}

let wakeLock = null;
async function wake() { try { wakeLock = await navigator.wakeLock?.request("screen"); } catch { /* not supported */ } }
function releaseWake() { try { wakeLock?.release(); } catch { /* already released */ } wakeLock = null; }

// ---------------------------------------------------------------- recording

const recActive = () => canRecord && !!session?.record.recording && !session.record.recording.stopped;

/** Clock started: start a clip for this question, or resume the paused one. */
async function recStartOrResume() {
  if (!recActive()) return;
  try {
    if (recorder.active) recorder.resume();
    else {
      const qid = session.record.questionIds[session.qi];
      const meta = { packId: P.id, recordId: session.record.id, questionId: qid };
      if (canTranscribe && asrMode() === "live") {
        meta.liveId = `${session.record.id}-${qid}-${Date.now().toString(36)}`;
        recorder.onSegment = onLiveSegment;
        currentLiveId = meta.liveId;
        warmUp();
      } else { recorder.onSegment = null; currentLiveId = null; }
      await recorder.begin(meta, P.exam.phases[session.clock.phase].id);
      // The examiner may have paused while the microphone was opening
      if (!Clock.isRunning(session.clock)) recorder.pause();
    }
  } catch (e) {
    console.warn("recording failed", e);
    session.record.recording.stopped = true; saveSession();
    $("recInd").textContent = S.recError;
    return;
  }
  renderRecInd(); renderClips();
}

/** Save the current clip, if any. Called when leaving a question. */
async function endClip() {
  if (!recorder.active) return;
  try {
    const clip = await recorder.end();
    if (!clip) return;
    const same = (await audioStore.forRecord(clip.recordId)).filter((c) => c.questionId === clip.questionId);
    clip.seq = same.reduce((m, c) => Math.max(m, c.seq), 0) + 1;
    clip.id = `${clip.recordId}-${clip.questionId}-${clip.seq}`;
    await audioStore.put(clip);
    clipCache.set(clip.id, clip);
    const L = clip.liveId && live.get(clip.liveId);
    if (L) { L.clipId = clip.id; finishLive(L); }
    else if (canTranscribe && asrMode() === "after") runTranscription(clip.id);
  } catch (e) {
    console.warn("saving recording failed", e);
  }
  currentLiveId = null;
  renderRecInd(); paintLive();
}

function renderRecInd() {
  const ind = $("recInd");
  if (!ind || !session) return;
  const r = session.record.recording;
  ind.hidden = !canRecord || !r;
  $("recStop").hidden = !recActive();
  if (!r) return;
  ind.classList.toggle("live", recorder.recording);
  ind.textContent = r.stopped ? S.recStopped : recorder.recording ? S.recLive : recorder.active ? S.recPaused : S.recOn;
  const spk = $("spkBtn");
  spk.hidden = !recActive() || !!session.record.solo;
  spk.disabled = !recorder.recording;
  if (!recorder.active) { spk.setAttribute("aria-pressed", "false"); spk.classList.remove("on"); }
  paintAsrInd();
}

// Object URLs for <audio> elements, per container, so they are freed on re-render
const clipUrls = new Map();
function clipList(container, clips, { withQuestion = false, onDelete = null } = {}) {
  (clipUrls.get(container) ?? []).forEach((u) => URL.revokeObjectURL(u));
  const urls = clips.map((c) => URL.createObjectURL(c.blob));
  clipUrls.set(container, urls);
  const phaseLabel = (id) => P.exam.phases.find((p) => p.id === id)?.label ?? id;
  const qn = (c) => session?.record.id === c.recordId
    ? session.record.questionIds.indexOf(c.questionId) + 1
    : (history.find((h) => h.id === c.recordId)?.questionIds.indexOf(c.questionId) ?? -1) + 1;
  container.innerHTML = clips.map((c, i) => {
    const label = [withQuestion ? S.question(qn(c)).replace(/^./, (x) => x.toUpperCase()) : "", clips.filter((x) => x.questionId === c.questionId).length > 1 ? S.clipPart(c.seq) : ""].filter(Boolean).join(" · ");
    const marks = (c.marks ?? []).map((m) => `${esc(phaseLabel(m.phase))} ${Clock.fmt(Math.floor(m.atMs / 1000))}`).join(" · ");
    const meta = [label ? `<b>${esc(label)}</b>` : "", marks ? `<span class="muted">${S.recMarks}: ${marks}</span>` : ""].filter(Boolean).join(" · ");
    return `<div class="clip"><div class="small">${meta}</div>
      <audio controls preload="metadata" src="${urls[i]}"></audio>
      <div class="row"><a class="small" href="${urls[i]}" download="${esc(`${c.packId}-${c.questionId}-${c.seq}.${extensionFor(c.mimeType)}`)}">${S.clipDownload}</a>
      ${onDelete ? `<button class="small" data-del="${esc(c.id)}">${S.clipDelete}</button>` : ""}</div>
      ${canTranscribe || c.transcript ? `<div class="tx" data-tx="${esc(c.id)}"></div>` : ""}</div>`;
  }).join("");
  container.querySelectorAll("audio").forEach(fixDuration);
  clips.forEach((c) => { clipCache.set(c.id, c); });
  container.querySelectorAll("[data-tx]").forEach((el) => renderTx(el, clipCache.get(el.dataset.tx)));
  if (onDelete) container.querySelectorAll("[data-del]").forEach((b) => b.onclick = async () => { await audioStore.deleteClip(b.dataset.del); onDelete(); });
}

async function renderClips() {
  const panel = $("clipsPanel");
  if (!panel || !session || !canRecord) return;
  const qid = session.record.questionIds[session.qi];
  let clips = [];
  try { clips = (await audioStore.forRecord(session.record.id)).filter((c) => c.questionId === qid); } catch { /* no IndexedDB */ }
  const canFinish = recorder.active && !recorder.recording;
  panel.hidden = !clips.length && !canFinish;
  clipList($("qclips"), clips, { onDelete: renderClips });
  $("clipFinish").hidden = !canFinish;
}

async function renderSummaryClips(rec) {
  const box = $("sumRec");
  if (!box) return;
  let clips = [];
  try { clips = await audioStore.forRecord(rec.id); } catch { /* no IndexedDB */ }
  clips.sort((a, b) => rec.questionIds.indexOf(a.questionId) - rec.questionIds.indexOf(b.questionId) || a.seq - b.seq);
  $("sumRecWrap").hidden = !clips.length && !rec.recording;
  if (!clips.length) { box.innerHTML = `<p class="muted small">${S.recNone}</p>`; $("recDelRound").hidden = true; return; }
  clipList(box, clips, { withQuestion: true, onDelete: () => renderSummaryClips(rec) });
  const missing = clips.filter((c) => !c.transcript);
  $("asrAll").hidden = !canTranscribe || !missing.length;
  $("asrAll").onclick = () => { missing.forEach((c) => runTranscription(c.id)); $("asrAll").hidden = true; };
  $("exportTxRow").hidden = !clips.some((c) => c.transcript);
  const del = $("recDelRound");
  del.hidden = false; del.textContent = S.recDeleteRound; delete del.dataset.arm;
  del.onclick = async () => {
    if (!del.dataset.arm) {
      del.dataset.arm = "1"; del.textContent = S.recDeleteRoundConfirm;
      setTimeout(() => { if (del.dataset.arm) { delete del.dataset.arm; del.textContent = S.recDeleteRound; } }, 4000);
      return;
    }
    await audioStore.deleteRecord(rec.id);
    renderSummaryClips(rec);
  };
}

// ---------------------------------------------------------------- transcription

const clipCache = new Map();   // clip id → clip, for re-rendering one transcript at a time

function asrMode() {
  if (prefs.asrMode) return prefs.asrMode;
  return prefs.asrAuto ? "after" : "live";   // earlier versions had an on/off switch
}

// ---- live transcription: segments cut at pauses while the examinee speaks
const live = new Map();        // liveId → { questionId, segments, pending, clipId, ms, audioMs, tier }
let currentLiveId = null;
let warm = { model: null, state: "", pct: 0 };

/** Load the model before the first answer, so live segments are not stuck behind a download. */
function warmUp() {
  const model = asrModel();
  if (!canTranscribe || asrMode() !== "live" || warm.model === model) return;
  warm = { model, state: "loading", pct: 0 };
  paintAsrInd();
  preload(model, (p) => { if (p.stage === "download" && p.total) { warm.pct = Math.floor((p.loaded / p.total) * 100); paintAsrInd(); } })
    .then(() => { warm.state = "ready"; paintAsrInd(); })
    .catch((e) => { warm = { model: null, state: "error", pct: 0, error: String(e?.message || e) }; paintAsrInd(); });
}

function onLiveSegment(seg, meta) {
  if (!meta?.liveId) return;
  let L = live.get(meta.liveId);
  if (!L) { L = { questionId: meta.questionId, segments: [], pending: 0, clipId: null, ms: 0, audioMs: 0, tier: null }; live.set(meta.liveId, L); }
  const entry = { startMs: seg.startMs, endMs: seg.endMs, status: "queued", chunks: [] };
  L.segments.push(entry); L.pending++; L.audioMs += seg.endMs - seg.startMs;
  paintLive(); paintAsrInd();
  transcribeSamples(seg.samples16k, { model: asrModel(), language: P.language, offsetMs: seg.startMs })
    .then((r) => { entry.chunks = r.chunks; entry.status = "done"; L.ms += r.ms; L.tier = r.tier; })
    .catch((e) => { entry.status = "error"; console.warn("live segment failed", e); })
    .finally(() => { L.pending--; paintLive(); paintAsrInd(); finishLive(L); maybeProbe(meta); });
}

/** Once the clip is saved and every segment is back, store the joined transcript on it. */
async function finishLive(L) {
  if (!L.clipId) return;
  if (L.pending) { paintTx(L.clipId); return; }
  const segs = [...L.segments].sort((a, b) => a.startMs - b.startMs);
  const chunks = segs.flatMap((s) => s.chunks);
  const modelId = asrModel();
  const t = {
    text: chunks.map((c) => c.text).join(" ").replace(/\s+/g, " ").trim(),
    chunks, model: modelId, modelLabel: ASR_MODELS.find((m) => m.id === modelId)?.label ?? modelId,
    tier: L.tier, ms: L.ms, audioMs: L.audioMs, live: true,
    segments: segs.length, failedSegments: segs.filter((s) => s.status === "error").length,
    createdAt: new Date().toISOString(),
  };
  try {
    const updated = await audioStore.update(L.clipId, { transcript: t });
    if (updated) clipCache.set(L.clipId, updated);
  } catch (e) { console.warn("saving live transcript failed", e); }
  paintTx(L.clipId);
  if (!$("summary").hidden) $("exportTxRow").hidden = false;
}

function paintAsrInd() {
  const el = $("asrInd");
  if (!el) return;
  const on = canTranscribe && asrMode() === "live" && recActive();
  el.hidden = !on;
  if (!on) return;
  const queued = [...live.values()].reduce((n, L) => n + L.pending, 0);
  el.textContent = warm.state === "loading" ? S.liveLoading(warm.pct)
    : warm.state === "error" ? S.liveError
    : queued ? S.liveQueued(queued) : S.liveKeepingUp;
}

/** Text so far for the clip being recorded now. */
function paintLive() {
  const panel = $("livePanel");
  if (!panel) return;
  const L = currentLiveId && live.get(currentLiveId);
  panel.hidden = !L || !L.segments.length;
  if (panel.hidden) return;
  const done = L.segments.filter((s) => s.status === "done").sort((a, b) => a.startMs - b.startMs);
  const clip = { marks: recorder.time?.marks, speakers: recorder.time?.speakers };
  const parts = transcriptParts({ chunks: done.flatMap((s) => s.chunks) }, clip.marks, clip.speakers);
  $("liveText").innerHTML = parts.map(partHtml).join("") + (L.pending ? `<p class="small muted"><span class="spinner" aria-hidden="true"></span> ${S.liveQueued(L.pending)}</p>` : "");
}

/** One transcript part, with phase and speaker labels. */
function partHtml(p) {
  const phase = p.phase && P.exam.phases.length > 1 ? (P.exam.phases.find((x) => x.id === p.phase)?.label ?? "") : "";
  const who = p.speaker === "examiner" ? S.spkLabel : "";
  return `<p class="${p.speaker === "examiner" ? "byexaminer" : ""}">${phase ? `<b class="txphase">${esc(phase)}</b> ` : ""}${who ? `<b class="txwho">${who}:</b> ` : ""}${esc(p.text)}</p>`;
}
const asrJobs = new Map();     // clip id → { stage, loaded, total, error }

function asrModel() {
  const m = ASR_MODELS.find((x) => x.id === prefs.asrModel);
  // A model tuned for another language falls back to the default for this pack
  return m && (!m.langs || m.langs.includes(P.language)) ? m.id : defaultModel(P.language);
}

async function runTranscription(clipId) {
  if (asrJobs.has(clipId) && !asrJobs.get(clipId).error) return;
  const job = { stage: "queued" };
  asrJobs.set(clipId, job);
  paintTx(clipId);
  try {
    const clip = clipCache.get(clipId) ?? await audioStore.get(clipId);
    if (!clip) { asrJobs.delete(clipId); return; }
    const modelId = asrModel();
    const t = await transcribe(clip.blob, {
      model: modelId,
      language: P.language,
      onProgress: (p) => { Object.assign(job, p); paintTx(clipId); },
    });
    t.modelLabel = ASR_MODELS.find((m) => m.id === modelId)?.label ?? modelId;
    const updated = await audioStore.update(clipId, { transcript: t });
    asrJobs.delete(clipId);
    if (updated) clipCache.set(clipId, updated);
    paintTx(clipId);
    if (!$("summary").hidden) $("exportTxRow").hidden = false;
  } catch (e) {
    console.warn("transcription failed", e);
    job.error = String(e?.message || e);
    paintTx(clipId);
  }
}

function paintTx(clipId) {
  document.querySelectorAll(`[data-tx="${CSS.escape(clipId)}"]`).forEach((el) => renderTx(el, clipCache.get(clipId)));
}

function jobStatus(job) {
  if (job.error) return S.asrFailed(job.error);
  if (job.stage === "download") return job.total ? S.asrDownload(Math.floor((job.loaded / job.total) * 100), Math.round(job.total / 1e6)) : S.asrDownloadUnknown;
  return { queued: S.asrQueued, decode: S.asrDecode, transcribe: S.asrWorking }[job.stage] ?? S.asrWorking;
}

function renderTx(el, clip) {
  if (!el || !clip) return;
  const id = clip.id, job = asrJobs.get(id), t = clip.transcript;
  const L = clip.liveId && live.get(clip.liveId);
  if (!t && L && L.pending) {
    el.innerHTML = `<p class="small muted" role="status"><span class="spinner" aria-hidden="true"></span> ${S.liveFinishing(L.pending)}</p>`;
    return;
  }
  if (job && !job.error) {
    el.innerHTML = `<p class="small muted" role="status"><span class="spinner" aria-hidden="true"></span> ${esc(jobStatus(job))}</p>`;
    return;
  }
  const err = job?.error ? `<p class="small errtext">${esc(jobStatus(job))}</p>` : "";
  if (!t) {
    el.innerHTML = err + (canTranscribe ? `<button class="small" data-run>${job?.error ? S.asrRedo : S.asrRun}</button>` : "");
    el.querySelector("[data-run]")?.addEventListener("click", () => runTranscription(id));
    return;
  }
  const parts = transcriptParts(t, clip.marks, clip.speakers);
  const body = parts.length ? parts.map(partHtml).join("") : `<p class="muted">${S.asrEmpty}</p>`;
  const edited = typeof t.edited === "string";
  el.innerHTML = `${err}<div class="txbody"><h4>${S.asrHeadingClip}${edited ? ` <span class="muted small">· ${S.asrEdited}</span>` : ""}</h4>${body}
    <p class="small muted">${esc(S.asrMeta(t.modelLabel ?? t.model, t.tier, (t.ms ?? 0) / 1000, (t.audioMs ?? 0) / 1000, !!t.live))} · ${S.asrCaveat}</p>
    ${t.failedSegments ? `<p class="small errtext">${S.liveFailed(t.failedSegments)}</p>` : ""}
    <div class="row"><button class="small" data-edit>${S.asrEdit}</button>${canTranscribe ? `<button class="small" data-run>${S.asrRedo}</button>` : ""}</div></div>`;
  el.querySelector("[data-run]")?.addEventListener("click", () => runTranscription(id));
  el.querySelector("[data-edit]").onclick = () => {
    el.innerHTML = `<div class="txbody"><h4>${S.asrHeadingClip}</h4>
      <textarea class="txedit" aria-label="${S.asrHeadingClip}">${esc(transcriptText(t))}</textarea>
      <div class="row"><button class="small primary" data-save>${S.asrSave}</button><button class="small" data-cancel>${S.asrCancel}</button>
      ${edited ? `<button class="small" data-revert>${S.asrRevert}</button>` : ""}</div></div>`;
    // `edited` is a string for a correction; null goes back to the model's text
    const save = async (edited) => {
      const next = { ...t };
      if (typeof edited === "string") next.edited = edited; else delete next.edited;
      const updated = await audioStore.update(id, { transcript: next });
      if (updated) clipCache.set(id, updated);
      paintTx(id);
    };
    el.querySelector("[data-save]").onclick = () => save(el.querySelector("textarea").value.trim());
    el.querySelector("[data-cancel]").onclick = () => renderTx(el, clip);
    el.querySelector("[data-revert]")?.addEventListener("click", () => save(null));
  };
}

/** Question id → [{ label, speaker, text }] for the export and the AI, in recording order. */
async function transcriptMap(rec) {
  const clips = (await audioStore.forRecord(rec.id)).sort((a, b) => a.seq - b.seq);
  const phaseLabel = (pid) => P.exam.phases.find((p) => p.id === pid)?.label ?? "";
  const map = new Map();
  for (const c of clips) {
    if (!c.transcript) continue;
    const list = map.get(c.questionId) ?? [];
    for (const p of transcriptParts(c.transcript, c.marks, c.speakers)) list.push({ label: p.phase ? phaseLabel(p.phase) : "", speaker: p.speaker, text: p.text });
    map.set(c.questionId, list);
  }
  return map;
}

// ---------------------------------------------------------------- live AI follow-ups

const probeState = new Map();   // `${recordId}|${qid}` → { checks, lastAt, inFlight, note }
const curQid = () => session?.record.questionIds[session.qi];
const pState = (qid) => {
  const k = `${session.record.id}|${qid}`;
  if (!probeState.has(k)) probeState.set(k, { checks: 0, lastAt: -Infinity, inFlight: false, note: "" });
  return probeState.get(k);
};
const MAX_PROBES = 3;

/** Transcript of the current question so far: saved clips plus the clip being recorded. */
async function partsSoFar(qid) {
  const parts = [...((await transcriptMap(session.record)).get(qid) ?? [])];
  const L = currentLiveId && live.get(currentLiveId);
  if (L && L.questionId === qid) {
    const done = L.segments.filter((x) => x.status === "done").sort((a, b) => a.startMs - b.startMs);
    const phaseLabel = (pid) => P.exam.phases.find((p) => p.id === pid)?.label ?? "";
    for (const p of transcriptParts({ chunks: done.flatMap((x) => x.chunks) }, recorder.time?.marks, recorder.time?.speakers)) {
      parts.push({ label: p.phase ? phaseLabel(p.phase) : "", speaker: p.speaker, text: p.text });
    }
  }
  return parts;
}

/** Called after each live segment is transcribed: check at a natural pause. */
function maybeProbe(meta) {
  if (!liveProbesOn() || !session || session.done || meta?.recordId !== session.record.id || meta.questionId !== curQid()) return;
  if (needsConsent(session.record)) return;
  const L = live.get(meta.liveId);
  const st = pState(meta.questionId);
  const ok = shouldProbe({
    speechMs: L?.audioMs ?? 0,
    sinceLastMs: performance.now() - st.lastAt,
    checks: st.checks,
    inFlight: st.inFlight,
    speaker: recorder.speakerNow,
    recording: recorder.recording,
  }, { maxChecks: MAX_PROBES });
  if (ok) runProbe(false);
}

async function runProbe(manual) {
  const qid = curQid();
  if (!qid || !aiConfig()) return;
  const st = pState(qid);
  if (st.inFlight) return;
  if (manual && !(await askConsent(session.record, $("probeConsent")))) return;
  const q = P.byQ.get(qid), a = session.record.answers[qid];
  const parts = await partsSoFar(qid);
  if (!parts.some((p) => p.speaker !== "examiner")) { st.note = S.probeNoSpeech; renderProbes(); return; }
  st.inFlight = true; st.checks++; st.lastAt = performance.now(); st.note = S.probeThinking;
  renderProbes();
  try {
    a.aiProbes ??= [];
    const { probe } = await suggestProbe(q, parts, a.aiProbes.map((p) => p.question));
    if (probe) {
      a.aiProbes.push({ ...probe, atMs: Math.round(recorder.time?.at(performance.now()) ?? 0), at: new Date().toISOString(), asked: false });
      saveSession();
      st.note = "";
      if (prefs.probeChime !== false) chime();
      // Alone, nobody else will ask it: the app interjects, like an examiner would
      if (session.record.solo) { const p = a.aiProbes[a.aiProbes.length - 1]; if (say(p.question)) { p.asked = true; saveSession(); } }
    } else st.note = S.probeNone;
  } catch (e) {
    st.note = errText(e);
  }
  st.inFlight = false;
  if (curQid() === qid) renderProbes();
}

function renderProbes() {
  const panel = $("probePanel");
  if (!panel || !session) return;
  const qid = curQid(), a = session.record.answers[qid];
  const probes = a.aiProbes ?? [];
  const on = canTranscribe && !!aiConfig() && (liveProbesOn() || probes.length);
  panel.hidden = !on;
  if (!on) return;
  const st = pState(qid);
  const left = Math.max(0, MAX_PROBES - st.checks);
  $("probeStatus").innerHTML = [
    st.inFlight ? `<span class="spinner" aria-hidden="true"></span> ${esc(st.note)}` : esc(st.note),
    liveProbesOn() && recActive() && asrMode() === "live" ? S.probeAuto(left) : S.probeManualOnly,
  ].filter(Boolean).join(" · ");
  $("probeNow").disabled = st.inFlight;
  const listenText = (id) => P.byQ.get(qid).listenFor.find((l) => l.id === id)?.text ?? "";
  $("probeList").innerHTML = probes.slice().reverse().map((p, i) => {
    const idx = probes.length - 1 - i;
    return `<div class="probe${i === 0 ? " latest" : ""}${p.asked ? " asked" : ""}">
      <p class="probeq">${esc(p.question)}</p>
      <p class="small muted">${esc(p.why)}${p.listenId ? ` · ${esc(listenText(p.listenId))}` : ""} · ${Clock.fmt(Math.floor(p.atMs / 1000))}</p>
      <div class="row"><button class="small" data-say="${idx}">${S.probeSay}</button><button class="small" data-asked="${idx}" aria-pressed="${!!p.asked}">${p.asked ? S.probeAskedYes : S.probeAsked}</button></div></div>`;
  }).join("");
  const voice = voiceFor(P.language);
  $("probeList").querySelectorAll("[data-say]").forEach((b) => {
    if (!voice) { b.disabled = true; b.title = S.noVoice; return; }
    b.title = voice.name;
    b.onclick = () => say(probes[+b.dataset.say].question);
  });
  $("probeVoice").hidden = !!voice || !probes.length;
  $("probeList").querySelectorAll("[data-asked]").forEach((b) => b.onclick = () => { const p = probes[+b.dataset.asked]; p.asked = !p.asked; saveSession(); renderProbes(); });
}

/**
 * A voice for the pack's language. Browsers fall back to an English voice
 * when asked for a language they lack, which makes Swedish unintelligible,
 * so we pick a matching voice ourselves or report that there is none.
 */
function voiceFor(lang) {
  if (typeof speechSynthesis === "undefined") return null;
  const want = String(lang || "sv").toLowerCase().slice(0, 2);
  const voices = speechSynthesis.getVoices().filter((v) => v.lang.toLowerCase().replace("_", "-").startsWith(want));
  // Prefer natural/online voices, then local ones
  return voices.find((v) => /natural|online|neural/i.test(v.name)) ?? voices.find((v) => v.localService) ?? voices[0] ?? null;
}
// Voices load asynchronously; repaint the buttons once they are known
if (typeof speechSynthesis !== "undefined") speechSynthesis.addEventListener?.("voiceschanged", () => { if (session && !$("run").hidden) renderProbes(); });

/** Read a question aloud with the browser's own voice (useful when practising alone). */
function say(text, onEnd) {
  const voice = voiceFor(P.language);
  if (!voice) { onEnd?.(); return false; }
  speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(text);
  u.voice = voice; u.lang = voice.lang;
  // The app's own voice reaches the microphone: mark it as the examiner's so it never counts as the answer
  u.onstart = () => { if (recorder.recording) recorder.setSpeaker("examiner"); };
  u.onend = u.onerror = () => { if (recorder.active) recorder.setSpeaker("examinee"); onEnd?.(); };
  speechSynthesis.speak(u);
  return true;
}

// ---------------------------------------------------------------- solo mode

const readQuestions = new Set();   // `${recordId}|${qid}` already read aloud

/** Solo: the first Start of a question reads it aloud, then starts the clock. True when it took over. */
function soloReadFirst() {
  if (!session.record.solo) return false;
  const qid = curQid(), key = `${session.record.id}|${qid}`;
  const r = Clock.read(session.clock, P.exam.phases, totalSec(), Date.now());
  if (readQuestions.has(key) || r.running || r.phaseFraction > 0 || !voiceFor(P.language)) return false;
  readQuestions.add(key);
  $("playBtn").disabled = true;
  $("playBtn").textContent = S.soloReading;
  say(P.byQ.get(qid).text, () => { $("playBtn").disabled = false; $("playBtn").click(); });
  return true;
}

/** Solo: when the follow-up phase starts, ask the newest AI suggestion, or the pack's first follow-up. */
function soloFollowup() {
  const qid = curQid(), q = P.byQ.get(qid), a = session.record.answers[qid];
  const probe = [...(a.aiProbes ?? [])].reverse().find((p) => !p.asked);
  const text = probe?.question ?? q.followups?.[0]?.text ?? P.generalFollowups[0];
  if (!text) return;
  if (probe) { probe.asked = true; saveSession(); renderProbes(); }
  say(text);
}

// ---------------------------------------------------------------- AI evaluation in the question view

let aiEvalBusy = false;

function renderAiRun() {
  const box = $("aiRunBox");
  if (!box || !session) return;
  const qid = curQid();
  const res = session.record.ai?.[qid];
  box.hidden = !(canTranscribe && aiConfig() && session.record.recording) && !res;
  $("aiEval").disabled = aiEvalBusy;
  $("aiEval").textContent = res ? S.aiEvalAgain : S.aiEval;
  if (!aiEvalBusy) $("aiEvalMsg").textContent = "";
  $("aiRunResult").innerHTML = res ? aiRunHtml(res, qid) : "";
  $("aiRunResult").querySelector("[data-light]")?.addEventListener("click", () => {
    session.record.answers[qid].light = res.result.light; saveSession(); renderQ();
  });
}

function aiRunHtml(res, qid) {
  const r = res.result, a = session.record.answers[qid];
  const q = P.byQ.get(qid);
  const light = a.pass ? "r" : a.light;
  const listenText = (id) => q.listenFor.find((l) => l.id === id)?.text ?? "";
  return `<div class="aicompact">
    ${r.summary ? `<p>${esc(r.summary)}</p>` : ""}
    ${r.light ? `<p class="small">${S.aiSuggestedLight}: <span class="pill ${r.light}">${S.lightName[r.light]}</span>${light ? ` <span class="muted">(${S.aiExaminerLight}: ${S.lightName[light]})</span>` : ` <button class="small" data-light>${S.aiUseLight}</button>`}</p>` : ""}
    ${r.gaps.length ? `<p class="small"><b>${S.aiGaps}:</b> ${r.gaps.map((g) => esc(g.text) + (g.listenId ? ` <span class="muted">(${esc(listenText(g.listenId))})</span>` : "")).join("; ")}</p>` : ""}
    ${r.errors.length ? `<p class="small"><b>${S.aiErrors}:</b> ${r.errors.map((e) => `”${esc(e.quote)}”${e.quoteFound ? "" : " ⚠"}: ${esc(e.issue)}`).join("; ")}</p>` : ""}
    ${r.probe ? `<p class="small"><b>${S.aiProbe}:</b> ${esc(r.probe)}</p>` : ""}
    <p class="small muted">${S.aiEvalNote} ${esc(res.model)} · ${esc(res.host)}</p></div>`;
}

/** Wait until every clip of the question has a transcript (live pieces may still be running). */
async function transcriptsReady(qid) {
  const clips = (await audioStore.forRecord(session.record.id)).filter((c) => c.questionId === qid);
  for (const c of clips) {
    if (c.transcript) continue;
    // Live pieces finish on their own; otherwise start (or join) a whole-clip transcription
    if (!(c.liveId && live.has(c.liveId))) runTranscription(c.id);
    for (let i = 0; i < 480; i++) {
      const cur = await audioStore.get(c.id);
      if (!cur || cur.transcript) break;
      if (asrJobs.get(c.id)?.error) throw new Error(asrJobs.get(c.id).error);
      await new Promise((r) => setTimeout(r, 500));
    }
  }
}

const evalRunning = new Set();

const evaluateCurrent = () => evaluateQuestion(curQid(), {});

/**
 * Analyse one question and fill what is still empty. `quiet` runs in the
 * background (solo mode, after moving on); `setLight` also sets the traffic
 * light when none is set, since in solo mode there is no examiner to do it.
 */
async function evaluateQuestion(qid, { quiet = false, setLight = false } = {}) {
  if (!aiConfig() || !qid || evalRunning.has(qid)) return;
  const rec = session.record;
  if (!quiet && !(await askConsent(rec, $("aiRunConsent")))) return;
  if (quiet && needsConsent(rec)) return;
  evalRunning.add(qid);
  if (!quiet) { aiEvalBusy = true; $("aiEval").disabled = true; }
  const msg = (t) => { if (!quiet && curQid() === qid) $("aiEvalMsg").innerHTML = t ? `<span class="spinner" aria-hidden="true"></span> ${esc(t)}` : ""; };
  try {
    if (!quiet && recorder.active) {
      msg(S.aiEvalStopping);
      if (Clock.isRunning(session.clock)) { Clock.pause(session.clock, Date.now()); releaseWake(); }
      await endClip();
      renderClock(); renderClips();
    }
    msg(S.aiEvalTranscribing);
    await transcriptsReady(qid);
    const parts = (await transcriptMap(rec)).get(qid) ?? [];
    if (!parts.some((p) => p.speaker !== "examiner")) throw new Error(S.aiEvalNoSpeech);
    msg(S.aiWorking);
    const res = await analyzeQuestion(rec, P.byQ.get(qid), parts);
    const a = rec.answers[qid];
    const n = fillUnrated(a, res.result);
    if (setLight && !a.light && !a.pass && res.result.light) { a.light = res.result.light; a.lightByAi = true; }
    persistRecord(rec);
    evalRunning.delete(qid);
    if (!quiet) aiEvalBusy = false;
    if (curQid() === qid && !$("run").hidden) { renderQ(); if (!quiet) $("aiEvalMsg").textContent = S.aiFilled(n); }
    // A finished solo round's summary fills in as the analyses arrive
    if (session.done && !$("summary").hidden && !summaryFromHistory) renderSummary(session.record, false);
  } catch (e) {
    evalRunning.delete(qid);
    if (!quiet) aiEvalBusy = false;
    if (!quiet && curQid() === qid) { renderAiRun(); $("aiEvalMsg").textContent = errText(e); }
    else console.warn("background evaluation failed", e);
  }
}

// ---------------------------------------------------------------- summary

let summaryFromHistory = false;
function renderSummary(rec, fromHistory) {
  summaryFromHistory = fromHistory;
  const sum = summarize(P, rec);
  const v = sum.verdict;
  const qlist = (xs) => xs.map((x) => `${x.n} (${S.lightName[x.light].toLowerCase()})`).join(", ");
  let html;
  if (v.kind === "none") html = `<p>${S.verdictNone}</p>`;
  else {
    const head = v.kind === "belowG" ? S.verdictBelowG(qlist(v.weak))
      : v.kind === "top" ? `${S.verdictG} ${S.verdictVG}`
      : S.verdictG + (v.weakTop.length ? ` ${S.verdictGtoVG(v.weakTop.map((c) => esc(c.text.toLowerCase())).join("; "))}` : "");
    html = `<p>${head}</p><p>${S.verdictCounts(v.lights.g, v.lights.y, v.lights.r)}${v.unlit ? ` ${S.verdictUnlit(v.unlit)}` : ""}</p>`;
  }
  const n = sum.perQuestion.length;
  const num = (x) => String(x).replace(".", ",");
  const text = exportText(P, rec, sum, S);

  $("summary").innerHTML = `
    <div class="row" style="justify-content:space-between">
      <h2>${esc(S.summaryTitle(rec.examinee || S.examineeShort, rec.setName))}</h2>
      <div class="row">
        ${fromHistory ? `<button id="sumBack">${S.backToStart}</button>` : `<button id="sumBack">${S.backToRun}</button><button class="primary" id="swap">${S.swapRoles}</button>`}
      </div>
    </div>
    <div class="verdict">${html}<p class="small muted">${S.verdictDisclaimer}</p></div>
    <div>
      <h3 style="margin-bottom:6px">${S.studyHeading}</h3>
      <p class="small muted" style="margin-bottom:6px">${S.studyIntro}</p>
      <div class="study">${sum.study.length ? sum.study.map((g) => `<div><span class="src">${esc(g.source)}</span> <span class="small muted">(${S.points(g.items.length)})</span><ul>${g.items.map((it) => `<li><span class="dot ${it.v}"></span><span>${esc(it.item.text)} <span class="small muted">· ${S.question(it.n)}${it.v === "unheard" ? ` · ${S.notHeard}` : ""} · ${sourceLine(it.item)}</span></span></li>`).join("")}</ul></div>`).join("") : `<p class="muted">${S.studyNone}</p>`}</div>
    </div>
    ${(P.terms ?? []).length ? `<div><h3 style="margin-bottom:6px">${S.termsToReview}</h3><div class="begs">${sum.unusedTerms.length ? sum.unusedTerms.map((t) => `<div class="beg" style="grid-template-columns:minmax(0,1fr)">${termCard(t)}</div>`).join("") : `<p class="muted">${S.termsAllUsed}</p>`}</div></div>` : ""}
    <div>
      <h3 style="margin-bottom:6px">${S.metersHeading}</h3>
      ${sum.criteria.map((x) => `<div class="meter"><span class="small">${esc(x.c.text)} <span class="crit">${esc((x.c.codes ?? x.c.levels).join(" · "))}</span></span><span class="track"><i style="width:${x.rated ? (x.score / n) * 100 : 0}%"></i></span><span class="small" style="font-family:var(--mono);font-variant-numeric:tabular-nums">${x.rated ? S.meterOf(num(x.score), x.rated) : S.meterNone}</span></div>`).join("")}
    </div>
    <div class="tbl"><table>
      <thead><tr><th>${S.tableQ}</th><th>${S.tableLight}</th><th>${S.tableCounts}</th></tr></thead>
      <tbody>${sum.perQuestion.map((p) => `<tr><td><b>${p.n}.</b> ${esc(p.q.text.length > 110 ? p.q.text.slice(0, 108) + "…" : p.q.text)}${p.a.note ? `<div class="small muted" style="margin-top:4px">${esc(p.a.note)}</div>` : ""}</td><td><span class="pill ${p.light || "n"}">${p.a.pass ? S.passName : S.lightName[p.light]}</span></td><td class="num">${p.counts.ja} / ${p.counts.delvis} / ${p.counts.nej} / ${p.counts.unrated}</td></tr>`).join("")}</tbody>
    </table></div>
    <div id="sumRecWrap" hidden>
      <h3 style="margin-bottom:6px">${S.recSummaryHeading}</h3>
      <p class="small muted" style="margin-bottom:8px">${S.recSummaryIntro}</p>
      <div class="clips" id="sumRec"></div>
      <div class="row"><button class="small" id="asrAll" hidden>${S.asrRunAll}</button><button class="small" id="recDelRound" hidden>${S.recDeleteRound}</button></div>
    </div>
    <div data-ai-wrap hidden>
      <h3 style="margin-bottom:6px">${S.aiSumHeading}</h3>
      <p class="small muted" style="margin-bottom:8px">${S.aiSumIntro}</p>
      <p class="small" id="aiFlash" aria-live="polite"></p>
      <div class="aibox" id="sumAi" data-ai-box></div>
    </div>
    <div>
      <h3 style="margin-bottom:6px">${S.exportHeading}</h3>
      <p class="small muted" style="margin-bottom:8px">${S.exportIntro}</p>
      <label class="row small" id="exportTxRow" hidden style="gap:6px;margin-bottom:6px"><input type="checkbox" id="exportTx"> ${S.exportWithTranscripts}</label>
      <p class="small muted" id="exportTxNote" hidden style="margin-bottom:6px">${S.exportTranscriptsNote}</p>
      <pre class="copy" id="copyText">${esc(text)}</pre>
      <div class="row" style="margin-top:8px"><button id="copyBtn">${S.copySummary}</button><span class="small muted" id="copyMsg" aria-live="polite"></span></div>
    </div>`;

  if (canRecord) renderSummaryClips(rec);
  if (canTranscribe) renderAiSummary(rec, $("sumAi"));
  $("copyBtn").onclick = () => copy($("copyText").textContent, $("copyMsg"), $("copyText"));
  $("exportTx").onchange = async () => {
    const on = $("exportTx").checked;
    $("exportTxNote").hidden = !on;
    $("copyText").textContent = exportText(P, rec, sum, S, on ? { transcripts: await transcriptMap(rec) } : {});
  };
  $("sumBack").onclick = () => { if (fromHistory) show("setup"); else { renderQ(); show("run"); } };
  if (!fromHistory) $("swap").onclick = () => {
    prefs.examinee = rec.examiner; prefs.examiner = rec.examinee; store.savePrefs(prefs);
    const cur = rec.setId && P.bySet.get(rec.setId);
    if (cur) {
      const same = P.sets.filter((s) => s.group === cur.group);
      selSet = same[(same.indexOf(cur) + 1) % same.length].id;
    } else if (rec.kind === "draw") drawn = [];   // a fresh draw for the other person
    buildSetup(); show("setup");
  };
}

// ---------------------------------------------------------------- helpers

/** Save a finished round edited from the summary, in history and in the session. */
function persistRecord(rec) {
  const copy = structuredClone(rec);
  const at = history.findIndex((h) => h.id === rec.id);
  if (at >= 0) history[at] = history[at] === rec ? rec : copy;
  if (session?.record.id === rec.id && session.record !== rec) session.record = structuredClone(rec);
  saveHistory(); saveSession();
}

function saveSession() {
  if (!session || !P) return;
  if (!store.saveSession(P.id, session)) console.warn(S.storageFull);
}
function saveHistory() {
  if (!store.saveHistory(P.id, history)) alertStorage();
}
function alertStorage() {
  const m = $("histMsg"); if (m) m.textContent = S.storageFull;
}

function copy(text, msgEl, preEl) {
  navigator.clipboard.writeText(text).then(
    () => { msgEl.textContent = S.copied; },
    () => {
      if (preEl) { const r = document.createRange(); r.selectNodeContents(preEl); const s = getSelection(); s.removeAllRanges(); s.addRange(r); }
      msgEl.textContent = S.copySelected;
    });
}

function download(name, obj) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(obj, null, 2)], { type: "application/json" }));
  const a = Object.assign(document.createElement("a"), { href: url, download: name });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

