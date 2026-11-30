// UI for the oral practice exam. Course content comes from a pack (see pack.js);
// nothing course-specific lives in this file.

import S from "./strings.sv.js";
import { loadPackFromUrl, loadPackFromFiles, validatePack, indexPack } from "./pack.js";
import * as Clock from "./clock.js";
import { newRecord, emptyAnswer, summarize, exportText, RATINGS } from "./summary.js";
import { store, mergeHistory } from "./store.js";

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const VIEWS = ["packs", "setup", "run", "summary"];

let P = null;          // indexed pack
let packRef = null;    // { kind: "bundled", path } | { kind: "local", id }
let session = null;    // { record, qi, clock, done }
let history = [];
let prefs = store.loadPrefs();
let selSet = null;
let bundled = [];
let packProblem = null; // { errors, warnings } from the last failed load

// ---------------------------------------------------------------- boot

init();

async function init() {
  try { bundled = await (await fetch("packs/index.json", { cache: "no-cache" })).json(); }
  catch { bundled = []; }
  $("changePack").textContent = S.packChange;
  $("changePack").onclick = () => showPacks();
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

  P = indexPack(raw);
  P.warnings = v.warnings;
  packRef = ref;
  store.saveLastPack(ref);
  history = store.loadHistory(P.id);
  session = loadValidSession();
  selSet = session?.record.setId ?? P.sets[0].id;
  document.title = P.title;
  $("title").textContent = P.title;
  $("subtitle").textContent = P.subtitle ?? "";
  $("changePack").hidden = false;
  buildSetup(); buildRun(); buildBank();
  show("setup");
  return true;
}

function loadValidSession() {
  const s = store.loadSession(P.id);
  if (!s?.record || s.record.packId !== P.id || !P.bySet.has(s.record.setId)) return null;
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
    ${local.length ? `<h3>${S.packLocal}</h3><div class="packlist">${local.map((p) => `<div class="packcard-wrap">${card(`data-local="${esc(p.id)}"`, p.title, p.course?.code ?? p.id)}<button class="small" data-remove="${esc(p.id)}">${S.packRemoveLocal}</button></div>`).join("")}</div>` : ""}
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
  $("packFile").onchange = (e) => openFiles(e.target.files);
  const drop = $("drop");
  drop.ondragover = (e) => { e.preventDefault(); drop.classList.add("over"); };
  drop.ondragleave = () => drop.classList.remove("over");
  drop.ondrop = (e) => { e.preventDefault(); drop.classList.remove("over"); openFiles(e.dataTransfer.files); };
  VIEWS.forEach((v) => { $(v).hidden = v !== "packs"; });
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
  const n = P.sets[0].questions.length;
  const totalSec = P.exam.minutesPerExaminee * 60;
  const margin = totalSec - perQ * n;
  $("setup").innerHTML = `
    <h2>${S.setupWho}</h2>
    <div class="names">
      <label>${S.examinee}<input type="text" id="nameEx" autocomplete="off"></label>
      <button class="swapbtn" id="swapNames" title="${S.swapNames}" aria-label="${S.swapNames}">⇄</button>
      <label>${S.examiner}<input type="text" id="nameExr" autocomplete="off"></label>
    </div>
    <div id="setgrid" class="omg"></div>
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
    <div class="row"><button class="primary" id="startBtn">${S.startRound}</button>
      <label class="row small muted" style="gap:6px"><input type="checkbox" id="beep"> ${S.beepOnPhase}</label>
      <button id="resumeBtn" hidden></button></div>`;
  $("nameEx").value = prefs.examinee;
  $("nameExr").value = prefs.examiner;
  $("beep").checked = prefs.beep !== false;
  const savePrefs = () => { prefs.examinee = $("nameEx").value.trim(); prefs.examiner = $("nameExr").value.trim(); prefs.beep = $("beep").checked; store.savePrefs(prefs); };
  $("nameEx").oninput = $("nameExr").oninput = $("beep").onchange = savePrefs;
  $("swapNames").onclick = () => { [$("nameEx").value, $("nameExr").value] = [$("nameExr").value, $("nameEx").value]; savePrefs(); };
  $("startBtn").onclick = () => {
    savePrefs();
    session = { record: newRecord(P, selSet, prefs.examinee, prefs.examiner), qi: 0, clock: Clock.newClock(), done: false };
    saveSession(); renderQ(); show("run");
  };
  $("resumeBtn").onclick = () => { renderQ(); show("run"); };
}

function renderSetup() {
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
    if (clear.dataset.arm) { history = []; saveHistory(); show("setup"); return; }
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
      <h3>${S.lightHeading}</h3>
      <div class="lights">
        <label class="light g"><input type="radio" name="light" id="lg" value="g"><span class="dot"></span>${S.lightG}</label>
        <label class="light y"><input type="radio" name="light" id="ly" value="y"><span class="dot"></span>${S.lightY}</label>
        <label class="light r"><input type="radio" name="light" id="lr" value="r"><span class="dot"></span>${S.lightR}</label>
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
    const c = session.clock, now = Date.now();
    if (Clock.isRunning(c)) { Clock.pause(c, now); releaseWake(); }
    else { Clock.start(c, now); wake(); audio(); }
    renderClock(); saveSession();
  };
  $("skipPhase").onclick = () => {
    const c = session.clock, last = P.exam.phases.length - 1;
    Clock.goToPhase(c, Math.min(c.phase + 1, last), Date.now());
    renderClock(); saveSession();
  };
  $("passBox").onchange = (e) => {
    const a = ans(); a.pass = e.target.checked;
    if (a.pass && !a.light) a.light = "r";
    renderQ(); saveSession();
  };
  ["g", "y", "r"].forEach((c) => $("l" + c).onchange = () => { ans().light = c; renderLights(); saveSession(); });
  $("note").oninput = (e) => { ans().note = e.target.value; saveSession(); };
  $("runEx").oninput = (e) => { session.record.examinee = e.target.value; renderRoles(); saveSession(); };
  $("runExr").oninput = (e) => { session.record.examiner = e.target.value; saveSession(); };
  $("runSwap").onclick = () => { const r = session.record; [r.examinee, r.examiner] = [r.examiner, r.examinee]; renderRoles(); saveSession(); };
  $("prevQ").onclick = () => gotoQ(session.qi - 1);
  $("toStart").onclick = () => { Clock.pause(session.clock, Date.now()); releaseWake(); saveSession(); show("setup"); };
  $("nextQ").onclick = () => {
    if (session.qi < session.record.questionIds.length - 1) return gotoQ(session.qi + 1);
    finishRound();
  };
}

function gotoQ(i) {
  Clock.resetForQuestion(session.clock, Date.now());
  releaseWake();
  session.qi = i;
  renderQ(); saveSession();
  window.scrollTo({ top: 0 });
}

function finishRound() {
  Clock.pause(session.clock, Date.now());
  releaseWake();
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
}

function renderLights() {
  const a = session.record.answers[session.record.questionIds[session.qi]];
  ["g", "y", "r"].forEach((c) => { const el = $("l" + c); el.checked = a.light === c; el.parentElement.classList.toggle("on", a.light === c); });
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

let wakeLock = null;
async function wake() { try { wakeLock = await navigator.wakeLock?.request("screen"); } catch { /* not supported */ } }
function releaseWake() { try { wakeLock?.release(); } catch { /* already released */ } wakeLock = null; }

// ---------------------------------------------------------------- summary

function renderSummary(rec, fromHistory) {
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
    <div>
      <h3 style="margin-bottom:6px">${S.exportHeading}</h3>
      <p class="small muted" style="margin-bottom:8px">${S.exportIntro}</p>
      <pre class="copy" id="copyText">${esc(text)}</pre>
      <div class="row" style="margin-top:8px"><button id="copyBtn">${S.copySummary}</button><span class="small muted" id="copyMsg" aria-live="polite"></span></div>
    </div>`;

  $("copyBtn").onclick = () => copy(text, $("copyMsg"), $("copyText"));
  $("sumBack").onclick = () => { if (fromHistory) show("setup"); else { renderQ(); show("run"); } };
  if (!fromHistory) $("swap").onclick = () => {
    prefs.examinee = rec.examiner; prefs.examiner = rec.examinee; store.savePrefs(prefs);
    const cur = P.bySet.get(rec.setId);
    const same = P.sets.filter((s) => s.group === cur.group);
    selSet = same[(same.indexOf(cur) + 1) % same.length].id;
    buildSetup(); show("setup");
  };
}

// ---------------------------------------------------------------- helpers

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

