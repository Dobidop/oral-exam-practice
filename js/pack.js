// Course pack: loading, assembling and validating. No DOM code here, so the
// same module runs in the browser and in tools/validate-pack.mjs.
//
// A pack is pack.json plus the files it names in `files` (criteria, questions,
// terms). The parts can also sit inline in pack.json, which is handy for a
// single-file pack.

export const SCHEMA_VERSION = 1;
const PARTS = ["criteria", "questions", "terms"];
// Optional parts: loaded when present, silently skipped when not. Excerpts hold
// short passages from course books, so they usually stay out of the repo.
const OPTIONAL = ["excerpts"];
const RATING_LEVEL_ID = /^[A-Za-z0-9_-]+$/;

/** Merge pack.json with its part files into one flat object. */
export function assemblePack(packJson, partFiles = {}) {
  const p = { ...packJson };
  const missing = [];
  for (const part of PARTS) {
    let data = p[part];
    const file = p.files?.[part];
    if (data === undefined && file) {
      if (!(file in partFiles)) { missing.push(file); continue; }
      data = partFiles[file];
    }
    if (part === "questions" && data && !Array.isArray(data)) {
      p.setGroups = data.setGroups ?? p.setGroups;
      p.categories = data.categories ?? p.categories;
      p.sets = data.sets ?? p.sets;
      p.questions = data.questions;
    } else if (data && !Array.isArray(data) && Array.isArray(data[part])) {
      p[part] = data[part];
    } else {
      p[part] = data;
    }
  }
  for (const part of OPTIONAL) {
    const file = p.files?.[part];
    if (p[part] === undefined && file && file in partFiles) {
      const data = partFiles[file];
      p[part] = data && typeof data === "object" && part in data ? data[part] : data;
    }
  }
  delete p.files;
  delete p.$schema;
  return { pack: p, missing };
}

/** Fetch pack.json at `url` and every part file relative to it. */
export async function loadPackFromUrl(url, fetchFn = globalThis.fetch) {
  const get = async (u) => {
    const r = await fetchFn(u, { cache: "no-cache" });
    if (!r.ok) throw new Error(`${u}: HTTP ${r.status}`);
    return r.json();
  };
  const packJson = await get(url);
  const base = new URL(url, globalThis.location?.href ?? "file:///");
  const files = {};
  for (const [part, name] of Object.entries(packJson.files ?? {})) {
    const href = new URL(name, base).href;
    if (OPTIONAL.includes(part)) {
      try { files[name] = await get(href); } catch { /* optional: fine to be absent */ }
    } else files[name] = await get(href);
  }
  return assemblePack(packJson, files);
}

/** Read a set of user-chosen File objects (pack.json + its parts, or one bundled file). */
export async function loadPackFromFiles(fileList) {
  const parsed = {};
  for (const f of fileList) {
    try { parsed[f.name] = JSON.parse(await f.text()); }
    catch (e) { return { pack: null, missing: [], parseError: `${f.name}: ${e.message}` }; }
  }
  const names = Object.keys(parsed);
  const main = names.find((n) => n === "pack.json") ??
    names.find((n) => parsed[n] && typeof parsed[n] === "object" && "schemaVersion" in parsed[n]);
  if (!main) return { pack: null, missing: ["pack.json"] };
  return assemblePack(parsed[main], parsed);
}

/**
 * Check a pack and return { errors, warnings }. Errors stop the pack from
 * loading. The checks are what the app relies on; schema/*.json documents the
 * same shape for editors.
 */
export function validatePack(p) {
  const errors = [], warnings = [];
  const err = (m) => errors.push(m), warn = (m) => warnings.push(m);
  const isStr = (v) => typeof v === "string" && v.trim() !== "";
  const arr = (v, name) => { if (!Array.isArray(v)) { err(`${name} saknas eller är inte en lista`); return []; } return v; };
  const uniq = (list, name) => {
    const seen = new Set();
    for (const x of list) {
      if (!isStr(x?.id) && typeof x?.id !== "number") { err(`${name}: ett objekt saknar id`); continue; }
      if (seen.has(x.id)) err(`${name}: id "${x.id}" finns flera gånger`);
      seen.add(x.id);
    }
    return seen;
  };

  if (!p || typeof p !== "object") return { errors: ["Paketet är tomt"], warnings };
  if (p.schemaVersion !== SCHEMA_VERSION) err(`schemaVersion ska vara ${SCHEMA_VERSION}, är ${JSON.stringify(p.schemaVersion)}`);
  if (!isStr(p.id)) err("id saknas");
  else if (!/^[A-Za-z0-9._-]+$/.test(p.id)) err(`id "${p.id}" får bara innehålla bokstäver a–z, siffror, punkt, bindestreck och understreck`);
  if (!isStr(p.title)) err("title saknas");

  // exam
  const exam = p.exam;
  if (!exam || typeof exam !== "object") err("exam saknas");
  else {
    if (!(exam.minutesPerExaminee > 0)) err("exam.minutesPerExaminee ska vara ett positivt tal");
    const phases = arr(exam.phases, "exam.phases");
    if (exam.phases && phases.length === 0) err("exam.phases är tom");
    uniq(phases, "exam.phases");
    phases.forEach((ph, i) => {
      if (!isStr(ph.label)) err(`exam.phases[${i}].label saknas`);
      if (!Number.isInteger(ph.seconds) || ph.seconds <= 0) err(`exam.phases[${i}].seconds ska vara ett positivt heltal`);
    });
  }

  // levels and criteria
  const levels = arr(p.levels, "levels");
  const levelIds = uniq(levels, "levels");
  levels.forEach((l) => { if (!RATING_LEVEL_ID.test(String(l.id))) err(`levels: ogiltigt id "${l.id}"`); });
  const criteria = arr(p.criteria, "criteria");
  uniq(criteria, "criteria");
  criteria.forEach((c) => {
    if (!isStr(c.text)) err(`criteria "${c.id}": text saknas`);
    if (!isStr(c.short)) err(`criteria "${c.id}": short saknas`);
    const lv = Array.isArray(c.levels) ? c.levels : [];
    if (!lv.length) err(`criteria "${c.id}": levels saknas, t.ex. ["G"]`);
    lv.forEach((l) => { if (!levelIds.has(l)) err(`criteria "${c.id}": nivån "${l}" finns inte i levels`); });
  });
  if (levels.length >= 2 && criteria.length && !criteria.some((c) => c.levels?.includes(levels[levels.length - 1].id)))
    warn(`Inget kriterium hör till den högsta nivån (${levels[levels.length - 1].id}), så omdömet kan aldrig visa den`);

  // terms
  const terms = p.terms === undefined ? [] : arr(p.terms, "terms");
  const termIds = uniq(terms, "terms");
  terms.forEach((t) => {
    for (const f of ["term", "definition", "source"]) if (!isStr(t[f])) err(`terms "${t.id}": ${f} saknas`);
  });

  // questions
  const questions = arr(p.questions, "questions");
  const qIds = uniq(questions, "questions");
  const listenIds = new Set();
  const usedTerms = new Set();
  questions.forEach((q) => {
    const at = `questions "${q.id}"`;
    if (!isStr(q.text)) err(`${at}: text saknas`);
    arr(q.followups ?? [], `${at}.followups`).forEach((f, i) => { if (!isStr(f?.text)) err(`${at}.followups[${i}]: text saknas`); });
    const lf = arr(q.listenFor, `${at}.listenFor`);
    if (q.listenFor && !lf.length) warn(`${at}: listenFor är tom`);
    lf.forEach((l, i) => {
      if (!isStr(l.id)) { err(`${at}.listenFor[${i}]: id saknas`); return; }
      if (listenIds.has(l.id)) err(`listenFor-id "${l.id}" finns flera gånger`);
      listenIds.add(l.id);
      if (!isStr(l.text)) err(`${at}.listenFor "${l.id}": text saknas`);
      if (!isStr(l.source)) warn(`${at}.listenFor "${l.id}": källa saknas`);
    });
    (q.terms ?? []).forEach((t) => {
      usedTerms.add(t);
      if (!termIds.has(t)) err(`${at}: begreppet "${t}" finns inte i terms`);
    });
  });

  // categories (optional): a question's category must exist when categories are defined
  const cats = p.categories === undefined ? [] : arr(p.categories, "categories");
  const catIds = uniq(cats, "categories");
  cats.forEach((c) => { if (!isStr(c.label)) err(`categories "${c.id}": label saknas`); });
  if (cats.length) {
    let none = 0;
    questions.forEach((q) => {
      if (q.category === undefined || q.category === "") none++;
      else if (!catIds.has(q.category)) err(`questions "${q.id}": kategorin "${q.category}" finns inte i categories`);
    });
    if (none) warn(`${none} ${none === 1 ? "fråga saknar" : "frågor saknar"} kategori`);
  }
  if (!isStr(p.language)) warn("language saknas: ange kursinnehållets språk, t.ex. \"sv\" (används för taligenkänning, uppläsning och AI-analys)");

  // sets
  const groups = p.setGroups ?? [];
  const groupIds = uniq(groups, "setGroups");
  const sets = arr(p.sets, "sets");
  uniq(sets, "sets");
  const inSet = new Set();
  sets.forEach((s) => {
    if (!isStr(s.name)) err(`sets "${s.id}": name saknas`);
    if (s.group !== undefined && !groupIds.has(s.group)) err(`sets "${s.id}": gruppen ${s.group} finns inte i setGroups`);
    const qs = arr(s.questions, `sets "${s.id}".questions`);
    if (s.questions && !qs.length) err(`sets "${s.id}": inga frågor`);
    qs.forEach((qid) => { inSet.add(qid); if (!qIds.has(qid)) err(`sets "${s.id}": frågan "${qid}" finns inte`); });
  });

  // excerpts: inline on a listen-for point, or a map from listen-for id to text
  const longEx = [];
  questions.forEach((q) => (q.listenFor ?? []).forEach((l) => {
    if (l.excerpt !== undefined && typeof l.excerpt !== "string") err(`listenFor "${l.id}": excerpt ska vara text`);
    else if (l.excerpt?.length > 2000) longEx.push(l.id);
  }));
  if (p.excerpts !== undefined) {
    if (!p.excerpts || typeof p.excerpts !== "object" || Array.isArray(p.excerpts)) err("excerpts ska vara ett objekt: listenFor-id → text");
    else for (const [id, v] of Object.entries(p.excerpts)) {
      const text = typeof v === "string" ? v : v?.text;
      if (typeof text !== "string") err(`excerpts "${id}": text saknas`);
      else if (!listenIds.has(id)) warn(`excerpts "${id}": det finns ingen sådan lyssna efter-punkt`);
      else if (text.length > 2000) longEx.push(id);
    }
  }
  if (longEx.length) warn(`${longEx.length} utdrag är längre än 2000 tecken och kortas när de skickas: ${longEx.slice(0, 5).join(", ")}`);

  // warnings that help authors but do not block
  const loose = questions.filter((q) => !inSet.has(q.id)).length;
  if (loose) warn(`${loose} ${loose === 1 ? "fråga ingår" : "frågor ingår"} inte i något set`);
  const unusedT = terms.filter((t) => !usedTerms.has(t.id)).length;
  if (unusedT) warn(`${unusedT} begrepp hör inte till någon fråga (de syns bara i begreppsbanken)`);
  const unverT = terms.filter((t) => t.verified === false).length;
  const unverL = questions.flatMap((q) => q.listenFor ?? []).filter((l) => l.verified === false).length;
  if (unverT || unverL) warn(`Ej kontrollerat mot källan (⚠): ${unverT} begrepp och ${unverL} lyssna efter-punkter`);

  return { errors, warnings };
}

/** Add lookup maps. Call only on a pack that passed validatePack. */
export function indexPack(p) {
  return {
    ...p,
    setGroups: p.setGroups ?? [],
    categories: p.categories ?? [],
    generalFollowups: p.generalFollowups ?? [],
    byQ: new Map(p.questions.map((q) => [q.id, q])),
    byTerm: new Map((p.terms ?? []).map((t) => [t.id, t])),
    bySet: new Map(p.sets.map((s) => [s.id, s])),
    termCategories: [...new Set((p.terms ?? []).map((t) => t.category || ""))],
  };
}

/** Strip the lookup maps again, for storing a pack as JSON. */
export function packToJson(ix) {
  const { byQ, byTerm, bySet, termCategories, ...rest } = ix;
  return rest;
}
