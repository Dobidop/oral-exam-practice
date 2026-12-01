// Pack editor UI. Edits a draft (plain pack object) and hands it back to the
// app to save. Inputs carry data-bind="path" and are written straight into the
// draft; structural changes (add, remove) re-render the affected section.

import { validatePack } from "./pack.js";
import { fmt, parseDuration } from "./clock.js";
import { getPath, setPath, newQuestion, newListenItem, removeQuestion, removeTerm, removeCategory, removeCriterion, uniqueSlug, nextId, bundle, split } from "./editor-model.js";

const DRAFT_KEY = "oralexam.v1.editorDraft";
let ctx = null, draft = null, root = null, filter = { q: "", cat: "" }, timer = null;

/** ctx: { S, esc, root (element), onSave(packJson), onClose(), download(name, obj) } */
export function initEditor(c) { ctx = c; root = c.root; }

export function openEditor(pack) {
  draft = structuredClone(pack);
  draft.categories ??= []; draft.terms ??= []; draft.sets ??= []; draft.setGroups ??= [];
  filter = { q: "", cat: "" };
  let saved = null;
  try { saved = JSON.parse(localStorage.getItem(DRAFT_KEY)); } catch { /* none */ }
  render(saved && saved.draft?.id === draft.id ? saved : null);
}

// ---------------------------------------------------------------- field helpers

const e = (s) => ctx.esc(s);

/** One labelled input bound to `path`. type: text | area | num | dur | csv | lines | bool | select */
function field(label, path, { type = "text", rows = 2, options = null, placeholder = "", hint = "", wide = false } = {}) {
  const v = getPath(draft, path);
  const attrs = `data-bind="${e(path)}" data-type="${type}"`;
  let input;
  if (type === "area") input = `<textarea ${attrs} rows="${rows}" placeholder="${e(placeholder)}">${e(v ?? "")}</textarea>`;
  else if (type === "lines") input = `<textarea ${attrs} rows="${rows}" placeholder="${e(placeholder)}">${e((v ?? []).map((x) => (typeof x === "string" ? x : x.text)).join("\n"))}</textarea>`;
  else if (type === "bool") return `<label class="edbool"><input type="checkbox" ${attrs}${v ? " checked" : ""}> ${label}</label>`;
  else if (type === "select") input = `<select ${attrs}>${options.map(([val, lab]) => `<option value="${e(val)}"${String(v ?? "") === String(val) ? " selected" : ""}>${e(lab)}</option>`).join("")}</select>`;
  else {
    const shown = type === "dur" ? fmt(v ?? 0) : type === "csv" ? (v ?? []).join(", ") : v ?? "";
    input = `<input type="text" ${attrs} value="${e(shown)}" placeholder="${e(placeholder)}"${type === "num" || type === "dur" ? ' inputmode="decimal"' : ""}>`;
  }
  return `<label class="edf${wide ? " wide" : ""}"><span>${label}</span>${input}${hint ? `<small class="muted">${hint}</small>` : ""}</label>`;
}

function parse(el) {
  const t = el.dataset.type, v = el.type === "checkbox" ? el.checked : el.value;
  if (t === "bool") return v;
  if (t === "num") { const n = Number(String(v).replace(",", ".")); return Number.isFinite(n) ? n : undefined; }
  if (t === "dur") return parseDuration(v) ?? undefined;
  if (t === "csv") return String(v).split(",").map((s) => s.trim()).filter(Boolean);
  if (t === "lines") {
    const lines = String(v).split("\n").map((s) => s.trim()).filter(Boolean);
    return el.dataset.bind.endsWith(".followups") ? lines.map((text) => ({ text })) : lines;
  }
  return t === "select" || t === "text" || t === "area" ? (v === "" && el.dataset.optional ? undefined : v) : v;
}

// ---------------------------------------------------------------- render

function render(resume) {
  const { S } = ctx;
  const langs = [["sv", "svenska (sv)"], ["en", "English (en)"], ["da", "dansk (da)"], ["nb", "norsk (nb)"], ["fi", "suomi (fi)"], ["de", "Deutsch (de)"]];
  if (draft.language && !langs.some(([v]) => v === draft.language)) langs.push([draft.language, draft.language]);
  root.innerHTML = `
    <div class="edbar">
      <h2>${S.edHeading}</h2>
      <span class="small" id="edStatus" aria-live="polite"></span>
      <div class="row">
        <button class="primary" data-act="save">${S.edSave}</button>
        <button data-act="dl-one">${S.edDownloadOne}</button>
        <button data-act="dl-repo">${S.edDownloadRepo}</button>
        <button data-act="close">${S.edClose}</button>
      </div>
    </div>
    ${resume ? `<div class="consent"><p>${S.edResume(new Date(resume.at).toLocaleString("sv-SE"))}</p><div class="row"><button class="primary" data-act="resume">${S.edResumeYes}</button><button data-act="discard">${S.edResumeNo}</button></div></div>` : ""}
    <details class="edissues" id="edIssues" hidden><summary></summary><ul></ul></details>
    <p class="small muted">${S.edIntro}</p>

    <details class="edsec" open><summary>${S.edBasics}</summary><div class="edgrid">
      ${field(S.edTitle, "title", { wide: true })}
      ${field(S.edSubtitle, "subtitle", { wide: true })}
      ${field(S.edId, "id", { hint: S.edIdHint })}
      ${field(S.edVersion, "version")}
      ${field(S.edLanguage, "language", { type: "select", options: langs, hint: S.edLanguageHint })}
      ${field(S.edCourseCode, "course.code")}
      ${field(S.edCourseName, "course.name")}
      ${field(S.edGeneralFollowups, "generalFollowups", { type: "lines", rows: 3, wide: true, hint: S.edOnePerLine })}
      ${field(S.edTermsNote, "termsNote", { type: "area", wide: true })}
    </div></details>

    <details class="edsec"><summary>${S.edExam}</summary><div class="edgrid">
      ${field(S.edExamName, "exam.name", { placeholder: "MTN1" })}
      ${field(S.timingTotal, "exam.minutesPerExaminee", { type: "num" })}
      ${draft.exam.phases.map((p, i) => `${field(`${S.edPhase} ${i + 1}`, `exam.phases.${i}.label`)}${field(S.edPhaseTime, `exam.phases.${i}.seconds`, { type: "dur" })}`).join("")}
      ${draft.levels.map((l, i) => `${field(`${S.edLevel} ${i + 1}: id`, `levels.${i}.id`)}${field(S.edLevelLabel, `levels.${i}.label`)}`).join("")}
    </div><p class="small muted">${S.edLevelsHint}</p></details>

    <details class="edsec"><summary>${S.edCriteria} (${draft.criteria.length})</summary><div id="edCrit"></div>
      <button class="small" data-act="add-crit">${S.edAddCriterion}</button></details>

    <details class="edsec"><summary>${S.edCategories} (${draft.categories.length})</summary><div id="edCats"></div>
      <div class="row"><input type="text" id="edNewCat" placeholder="${S.edNewCategory}" style="max-width:280px"><button class="small" data-act="add-cat">${S.edAdd}</button></div></details>

    <details class="edsec" open><summary>${S.edQuestions} (${draft.questions.length})</summary>
      <div class="row small">
        <input type="text" id="edQSearch" placeholder="${S.pickSearch}" style="max-width:240px" value="${e(filter.q)}">
        <select id="edQCat"><option value="">${S.pickAllCats}</option>${draft.categories.map((c) => `<option value="${e(c.id)}"${filter.cat === c.id ? " selected" : ""}>${e(c.label)}</option>`).join("")}</select>
        <button class="small" data-act="add-q">${S.edAddQuestion}</button>
      </div>
      <div id="edQList" class="edlist"></div></details>

    <details class="edsec"><summary>${S.edTerms} (${draft.terms.length})</summary>
      <button class="small" data-act="add-term">${S.edAddTerm}</button>
      <div id="edTerms" class="edlist"></div></details>

    <details class="edsec"><summary>${S.edSets} (${draft.sets.length})</summary>
      <p class="small muted">${S.edSetsHint}</p>
      <button class="small" data-act="add-set">${S.edAddSet}</button>
      <div id="edSets" class="edlist"></div></details>`;
  renderCriteria(); renderCats(); renderQuestions(); renderTerms(); renderSets();
  bind();
  validate();
}

function renderCriteria() {
  const { S } = ctx;
  root.querySelector("#edCrit").innerHTML = draft.criteria.map((c, i) => `<div class="edcard"><div class="edgrid">
    ${field("id", `criteria.${i}.id`)}${field(S.edShort, `criteria.${i}.short`)}
    ${field(S.edCritText, `criteria.${i}.text`, { wide: true })}
    ${field(S.edCodes, `criteria.${i}.codes`, { type: "csv", placeholder: "G2, VG1" })}
    <div class="edf"><span>${S.edLevels}</span><div class="row">${draft.levels.map((l) => `<label class="edbool"><input type="checkbox" data-critlevel="${i}" value="${e(l.id)}"${(c.levels ?? []).includes(l.id) ? " checked" : ""}> ${e(l.id)}</label>`).join("")}</div></div>
    </div><button class="small danger" data-act="del-crit" data-id="${e(c.id)}">${S.edRemove}</button></div>`).join("");
}

function renderCats() {
  const { S } = ctx;
  root.querySelector("#edCats").innerHTML = draft.categories.map((c, i) => `<div class="edrow">
    ${field(`${S.edCategory} (${e(c.id)}) · ${draft.questions.filter((q) => q.category === c.id).length} ${S.edQuestionsShort}`, `categories.${i}.label`)}
    <button class="small danger" data-act="del-cat" data-id="${e(c.id)}">${S.edRemove}</button></div>`).join("") || `<p class="small muted">${S.edNoCategories}</p>`;
}

function qMatches(q) {
  const t = filter.q.toLowerCase();
  return (!filter.cat || q.category === filter.cat) && (!t || [q.id, q.text, q.part].join(" ").toLowerCase().includes(t));
}

function renderQuestions() {
  const { S } = ctx;
  const catName = (id) => draft.categories.find((c) => c.id === id)?.label ?? "";
  root.querySelector("#edQList").innerHTML = draft.questions.map((q, i) => qMatches(q) ? `<details class="edq" data-qi="${i}">
    <summary><span class="muted">${e(q.id)}</span> <span data-qsum="${i}">${e(q.text || S.edUntitled)}</span>${q.category ? ` <span class="tag">${e(catName(q.category))}</span>` : ""}</summary>
    <div class="edqbody"></div></details>` : "").join("") || `<p class="small muted">${S.bankNone}</p>`;
  root.querySelectorAll("#edQList details.edq").forEach((d) => d.addEventListener("toggle", () => { if (d.open) renderQuestionBody(d, +d.dataset.qi); }));
}

function renderQuestionBody(d, i) {
  const { S } = ctx;
  const q = draft.questions[i];
  const base = `questions.${i}`;
  d.querySelector(".edqbody").innerHTML = `<div class="edgrid">
    ${field(S.edQText, `${base}.text`, { type: "area", rows: 3, wide: true })}
    ${field(S.edCategory, `${base}.category`, { type: "select", options: [["", "–"], ...draft.categories.map((c) => [c.id, c.label])] })}
    ${field(S.edPart, `${base}.part`)}
    ${field(S.edObjectives, `${base}.objectives`, { wide: true })}
    ${field(S.edFollowups, `${base}.followups`, { type: "lines", rows: 3, wide: true, hint: S.edOnePerLine })}
    </div>
    <h4>${S.listenHeading}</h4>
    ${q.listenFor.map((l, j) => `<div class="edcard"><div class="edgrid">
      ${field(`${S.edPoint} ${e(l.id)}`, `${base}.listenFor.${j}.text`, { type: "area", wide: true })}
      ${field(S.source, `${base}.listenFor.${j}.source`, { wide: true, placeholder: "Författare (år) s. 12" })}
      ${field(S.edVerified, `${base}.listenFor.${j}.verified`, { type: "bool" })}
      <details class="wide"><summary class="small">${S.edExcerpt}${draft.excerpts?.[l.id] ? " ✓" : ""}</summary>
        ${field("", `excerpts.${l.id}`, { type: "area", rows: 4, wide: true, hint: S.edExcerptHint })}</details>
      </div><button class="small danger" data-act="del-listen" data-qi="${i}" data-li="${j}">${S.edRemove}</button></div>`).join("")}
    <button class="small" data-act="add-listen" data-qi="${i}">${S.edAddPoint}</button>
    <h4>${S.edQTerms}</h4>
    <div class="catpick small">${draft.terms.map((t) => `<label class="chip"><input type="checkbox" data-qterm="${i}" value="${e(t.id)}"${(q.terms ?? []).includes(t.id) ? " checked" : ""}> ${e(t.term)}</label>`).join("") || `<span class="muted">${S.edNoTerms}</span>`}</div>
    <div class="row" style="margin-top:8px"><button class="small danger" data-act="del-q" data-id="${e(q.id)}">${S.edRemoveQuestion}</button></div>`;
  // verified defaults to true when absent; show that
  const v = d.querySelectorAll('[data-type="bool"]');
  v.forEach((cb) => { if (getPath(draft, cb.dataset.bind) === undefined) cb.checked = true; });
}

function renderTerms() {
  const { S } = ctx;
  root.querySelector("#edTerms").innerHTML = draft.terms.map((t, i) => `<details class="edq" data-ti="${i}"><summary><span data-tsum="${i}">${e(t.term || S.edUntitled)}</span> <span class="muted">${e(t.category ?? "")}</span></summary><div class="edtbody"></div></details>`).join("");
  root.querySelectorAll("#edTerms details").forEach((d) => d.addEventListener("toggle", () => {
    if (!d.open) return;
    const i = +d.dataset.ti, b = `terms.${i}`;
    d.querySelector(".edtbody").innerHTML = `<div class="edgrid">
      ${field(S.edTerm, `${b}.term`)}${field(S.edCategory, `${b}.category`)}
      ${field(S.edDefinition, `${b}.definition`, { type: "area", wide: true })}
      ${field(S.scenario, `${b}.scenario`, { type: "area", wide: true })}
      ${field(S.edScenarioOwn, `${b}.scenarioIsOwn`, { type: "bool" })}
      ${field(S.source, `${b}.source`, { wide: true })}
      ${field(S.edVerified, `${b}.verified`, { type: "bool" })}
      </div><button class="small danger" data-act="del-term" data-id="${e(draft.terms[i].id)}">${S.edRemove}</button>`;
    d.querySelectorAll('[data-type="bool"]').forEach((cb) => { if (cb.dataset.bind.endsWith("verified") && getPath(draft, cb.dataset.bind) === undefined) cb.checked = true; });
  }));
}

function renderSets() {
  const { S } = ctx;
  root.querySelector("#edSets").innerHTML = draft.sets.map((s, i) => `<details class="edq" data-si="${i}"><summary>${e(s.name || S.edUntitled)} <span class="muted">${s.questions.length} ${S.edQuestionsShort}</span></summary><div class="edsbody"></div></details>`).join("");
  root.querySelectorAll("#edSets details").forEach((d) => d.addEventListener("toggle", () => {
    if (!d.open) return;
    const i = +d.dataset.si, s = draft.sets[i];
    d.querySelector(".edsbody").innerHTML = `<div class="edgrid">${field(S.edSetName, `sets.${i}.name`)}${field(S.edSetFocus, `sets.${i}.focus`, { wide: true })}</div>
      <div class="qbank small">${draft.questions.map((q) => `<label class="qrow${s.questions.includes(q.id) ? " on" : ""}"><input type="checkbox" data-setq="${i}" value="${e(q.id)}"${s.questions.includes(q.id) ? " checked" : ""}><span class="qnum">${s.questions.indexOf(q.id) + 1 || ""}</span><span>${e(q.text || q.id)}</span></label>`).join("")}</div>
      <button class="small danger" data-act="del-set" data-si="${i}">${S.edRemove}</button>`;
  }));
}

// ---------------------------------------------------------------- events

function bind() {
  root.oninput = root.onchange = (ev) => {
    const el = ev.target;
    if (el.id === "edQSearch") { filter.q = el.value; renderQuestions(); return; }
    if (el.id === "edQCat") { filter.cat = el.value; renderQuestions(); return; }
    if (el.dataset.bind) {
      if (ev.type === "input" && (el.type === "checkbox" || el.tagName === "SELECT")) return;
      let v = parse(el);
      // An emptied excerpt is removed rather than kept as ""
      if (el.dataset.bind.startsWith("excerpts.") && !String(v ?? "").trim()) v = undefined;
      if (el.dataset.bind.endsWith(".category") && v === "") v = undefined;
      setPath(draft, el.dataset.bind, v);
      const m = el.dataset.bind.match(/^questions\.(\d+)\.text$/);
      if (m) { const s = root.querySelector(`[data-qsum="${m[1]}"]`); if (s) s.textContent = v || ctx.S.edUntitled; }
      const t = el.dataset.bind.match(/^terms\.(\d+)\.term$/);
      if (t) { const s = root.querySelector(`[data-tsum="${t[1]}"]`); if (s) s.textContent = v || ctx.S.edUntitled; }
      changed();
      return;
    }
    if (ev.type !== "change") return;
    if (el.dataset.critlevel !== undefined) {
      const c = draft.criteria[+el.dataset.critlevel];
      c.levels = el.checked ? [...new Set([...(c.levels ?? []), el.value])] : (c.levels ?? []).filter((x) => x !== el.value);
      changed();
    } else if (el.dataset.qterm !== undefined) {
      const q = draft.questions[+el.dataset.qterm];
      q.terms = el.checked ? [...(q.terms ?? []), el.value] : (q.terms ?? []).filter((x) => x !== el.value);
      changed();
    } else if (el.dataset.setq !== undefined) {
      const s = draft.sets[+el.dataset.setq];
      s.questions = el.checked ? [...s.questions, el.value] : s.questions.filter((x) => x !== el.value);
      const d = el.closest("details"); d.open = false; renderSets();
      root.querySelector(`#edSets details[data-si="${el.dataset.setq}"]`).open = true;
      changed();
    }
  };
  root.onclick = (ev) => {
    const b = ev.target.closest("[data-act]");
    if (!b) return;
    const { S } = ctx;
    const act = b.dataset.act;
    if (act === "save") return save();
    if (act === "close") { localStorage.removeItem(DRAFT_KEY); return ctx.onClose(); }
    if (act === "dl-one") return ctx.download(`${draft.id}.pack.json`, bundle(draft));
    if (act === "dl-repo") { const files = split(draft); for (const [name, obj] of Object.entries(files)) ctx.download(name, obj); return; }
    if (act === "resume") { draft = JSON.parse(localStorage.getItem(DRAFT_KEY)).draft; return render(null); }
    if (act === "discard") { localStorage.removeItem(DRAFT_KEY); return render(null); }
    if (act === "add-q") {
      const q = newQuestion(draft, filter.cat);
      draft.questions.push(q); filter.q = "";
      render(null);
      const d = root.querySelector(`#edQList details[data-qi="${draft.questions.length - 1}"]`);
      if (d) { d.open = true; d.scrollIntoView({ block: "center" }); d.querySelector("textarea")?.focus(); }
    } else if (act === "del-q") {
      if (!confirmTwice(b, S.edConfirm)) return;
      removeQuestion(draft, b.dataset.id); render(null);
    } else if (act === "add-listen" || act === "del-listen") {
      const i = +b.dataset.qi, q = draft.questions[i];
      if (act === "add-listen") q.listenFor.push(newListenItem(q));
      else { const [gone] = q.listenFor.splice(+b.dataset.li, 1); if (draft.excerpts) delete draft.excerpts[gone.id]; }
      renderQuestionBody(b.closest("details.edq"), i);
    } else if (act === "add-term") {
      const id = nextId("t", draft.terms.map((t) => t.id));
      draft.terms.push({ id, term: "", category: "", definition: "", source: "" });
      render(null);
      const d = root.querySelector(`#edTerms details[data-ti="${draft.terms.length - 1}"]`);
      if (d) { d.closest(".edsec").open = true; d.open = true; d.scrollIntoView({ block: "center" }); }
    } else if (act === "del-term") {
      if (!confirmTwice(b, S.edConfirm)) return;
      removeTerm(draft, b.dataset.id); render(null);
    } else if (act === "add-cat") {
      const label = root.querySelector("#edNewCat").value.trim();
      if (!label) return;
      draft.categories.push({ id: uniqueSlug(label, draft.categories.map((c) => c.id)), label }); render(null);
      root.querySelector("#edCats").closest(".edsec").open = true;
    } else if (act === "del-cat") {
      removeCategory(draft, b.dataset.id); render(null);
      root.querySelector("#edCats").closest(".edsec").open = true;
    } else if (act === "add-crit") {
      draft.criteria.push({ id: nextId("k", draft.criteria.map((c) => c.id)), short: "", text: "", codes: [], levels: [draft.levels[0]?.id].filter(Boolean) });
      render(null); root.querySelector("#edCrit").closest(".edsec").open = true;
    } else if (act === "del-crit") {
      removeCriterion(draft, b.dataset.id); render(null); root.querySelector("#edCrit").closest(".edsec").open = true;
    } else if (act === "add-set") {
      const id = nextId("S", draft.sets.map((s) => s.id));
      draft.sets.push({ id, name: `Set ${draft.sets.length + 1}`, focus: "", questions: [] });
      render(null); root.querySelector("#edSets").closest(".edsec").open = true;
    } else if (act === "del-set") {
      draft.sets.splice(+b.dataset.si, 1); render(null); root.querySelector("#edSets").closest(".edsec").open = true;
    }
    changed();
  };
}

/** Destructive buttons need a second click within four seconds. */
function confirmTwice(b, text) {
  if (b.dataset.arm) return true;
  const was = b.textContent;
  b.dataset.arm = "1"; b.textContent = text;
  setTimeout(() => { delete b.dataset.arm; b.textContent = was; }, 4000);
  return false;
}

function changed() {
  clearTimeout(timer);
  timer = setTimeout(() => {
    try { localStorage.setItem(DRAFT_KEY, JSON.stringify({ draft, at: new Date().toISOString() })); } catch { /* full */ }
    validate();
  }, 300);
}

function validate() {
  const { S } = ctx;
  const { errors, warnings } = validatePack(bundle(draft, { withExcerpts: true }));
  const status = root.querySelector("#edStatus");
  status.textContent = errors.length ? S.edErrors(errors.length) : S.edValid(warnings.length);
  status.className = "small " + (errors.length ? "errtext" : "muted");
  root.querySelector('[data-act="save"]').disabled = errors.length > 0;
  const box = root.querySelector("#edIssues");
  box.hidden = !errors.length && !warnings.length;
  box.querySelector("summary").textContent = S.edIssues(errors.length, warnings.length);
  box.querySelector("ul").innerHTML = [...errors.map((x) => `<li class="errtext">${e(x)}</li>`), ...warnings.map((x) => `<li class="muted">${e(x)}</li>`)].join("");
  if (errors.length) box.open = true;
  return errors.length === 0;
}

function save() {
  if (!validate()) return;
  localStorage.removeItem(DRAFT_KEY);
  // Saved in this browser with its excerpts; downloads leave excerpts out by default
  ctx.onSave(bundle(draft, { withExcerpts: true }));
}
