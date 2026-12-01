// Data side of the pack editor. Pure: no DOM. The editor works on a "draft",
// a plain pack object with its parts inline (as assemblePack returns it).

import { SCHEMA_VERSION } from "./pack.js";

/** Read a value by dotted path: "questions.3.listenFor.0.text". */
export function getPath(obj, path) {
  return path.split(".").reduce((o, k) => (o == null ? undefined : o[k]), obj);
}

/** Set a value by dotted path, creating objects on the way. `undefined` deletes the key. */
export function setPath(obj, path, value) {
  const keys = path.split(".");
  let o = obj;
  for (let i = 0; i < keys.length - 1; i++) {
    const k = keys[i];
    if (o[k] == null) o[k] = /^\d+$/.test(keys[i + 1]) ? [] : {};
    o = o[k];
  }
  const last = keys[keys.length - 1];
  if (value === undefined) delete o[last]; else o[last] = value;
}

/** URL- and id-safe slug from a label: "Kvalitet: validitet" → "kvalitet-validitet". */
export function slug(text) {
  return String(text ?? "").toLowerCase()
    .replace(/[åä]/g, "a").replace(/ö/g, "o").replace(/é/g, "e")
    .replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "x";
}

/** A new id with `prefix` that is not in `taken`: Q1, Q2 … */
export function nextId(prefix, taken) {
  const set = new Set(taken);
  for (let i = 1; ; i++) if (!set.has(`${prefix}${i}`)) return `${prefix}${i}`;
}

/** A slug-based id that is unique among `taken`. */
export function uniqueSlug(label, taken) {
  const base = slug(label), set = new Set(taken);
  if (!set.has(base)) return base;
  for (let i = 2; ; i++) if (!set.has(`${base}-${i}`)) return `${base}-${i}`;
}

export function newQuestion(draft, category = "") {
  const id = nextId("Q", draft.questions.map((q) => q.id));
  return { id, ...(category ? { category } : {}), text: "", followups: [], listenFor: [{ id: `${id}-L1`, text: "", source: "" }], terms: [] };
}

export function newListenItem(q) {
  return { id: nextId(`${q.id}-L`, q.listenFor.map((l) => l.id)), text: "", source: "" };
}

/** Remove a question and every reference to it. */
export function removeQuestion(draft, id) {
  draft.questions = draft.questions.filter((q) => q.id !== id);
  for (const s of draft.sets ?? []) s.questions = s.questions.filter((x) => x !== id);
  if (draft.excerpts) for (const k of Object.keys(draft.excerpts)) if (k.startsWith(`${id}-L`)) delete draft.excerpts[k];
}

/** Remove a term and every reference to it. */
export function removeTerm(draft, id) {
  draft.terms = (draft.terms ?? []).filter((t) => t.id !== id);
  for (const q of draft.questions) if (q.terms) q.terms = q.terms.filter((t) => t !== id);
}

/** Remove a category; its questions become uncategorised. */
export function removeCategory(draft, id) {
  draft.categories = (draft.categories ?? []).filter((c) => c.id !== id);
  for (const q of draft.questions) if (q.category === id) delete q.category;
}

/** Remove a criterion. */
export function removeCriterion(draft, id) {
  draft.criteria = draft.criteria.filter((c) => c.id !== id);
}

/** A minimal valid pack to start from. */
export function blankPack(language = "sv") {
  return {
    schemaVersion: SCHEMA_VERSION,
    id: `nytt-paket-${Date.now().toString(36)}`,
    version: "0.1.0",
    title: "Nytt kurspaket",
    language,
    course: { code: "", name: "" },
    exam: { name: "", minutesPerExaminee: 15, phases: [{ id: "answer", label: "Svar", seconds: 150 }, { id: "followup", label: "Följdfråga", seconds: 60 }] },
    levels: [{ id: "G", label: "Godkänt" }, { id: "VG", label: "Väl godkänt" }],
    criteria: [{ id: "kalla", short: "källa", text: "Namngav en källa och vad den visar", codes: [], levels: ["G"] }],
    categories: [],
    setGroups: [],
    sets: [],
    questions: [],
    terms: [],
  };
}

const PARTS_ORDER = ["$schema", "schemaVersion", "id", "version", "title", "subtitle", "language", "course", "exam", "levels", "generalFollowups", "termsNote"];

/** One self-contained pack file: everything inline. Excerpts are left out unless asked for. */
export function bundle(draft, { withExcerpts = false } = {}) {
  const out = {};
  for (const k of PARTS_ORDER) if (draft[k] !== undefined && k !== "$schema") out[k] = draft[k];
  out.criteria = draft.criteria;
  out.categories = draft.categories ?? [];
  out.setGroups = draft.setGroups ?? [];
  out.sets = draft.sets ?? [];
  out.questions = draft.questions;
  out.terms = draft.terms ?? [];
  if (withExcerpts && draft.excerpts && Object.keys(draft.excerpts).length) out.excerpts = draft.excerpts;
  return out;
}

/** The repo layout: pack.json plus criteria, questions and terms files (excerpts separate, git-ignored). */
export function split(draft) {
  const pack = {};
  for (const k of PARTS_ORDER) if (draft[k] !== undefined && k !== "$schema") pack[k] = draft[k];
  const files = { criteria: "criteria.json", questions: "questions.json", terms: "terms.json" };
  const hasEx = draft.excerpts && Object.keys(draft.excerpts).length;
  if (hasEx) files.excerpts = "excerpts.json";
  const result = {
    "pack.json": { $schema: "../../schema/pack.schema.json", ...pack, files },
    "criteria.json": { $schema: "../../schema/criteria.schema.json", criteria: draft.criteria },
    "questions.json": { $schema: "../../schema/questions.schema.json", categories: draft.categories ?? [], setGroups: draft.setGroups ?? [], sets: draft.sets ?? [], questions: draft.questions },
    "terms.json": { $schema: "../../schema/terms.schema.json", terms: draft.terms ?? [] },
  };
  if (hasEx) result["excerpts.json"] = { $schema: "../../schema/excerpts.schema.json", excerpts: draft.excerpts };
  return result;
}
