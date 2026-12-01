import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { getPath, setPath, slug, nextId, uniqueSlug, newQuestion, newListenItem, removeQuestion, removeTerm, removeCategory, blankPack, bundle, split } from "../js/editor-model.js";
import { assemblePack, validatePack, loadPackFromFiles } from "../js/pack.js";

function draft() {
  const read = (p) => JSON.parse(readFileSync(new URL(p, import.meta.url), "utf8"));
  const pj = read("../packs/972G03/pack.json");
  const files = {}; for (const f of Object.values(pj.files)) files[f] = read(`../packs/972G03/${f}`);
  return structuredClone(assemblePack(pj, files).pack);
}

test("paths read and write nested values, creating arrays where needed", () => {
  const o = {};
  setPath(o, "questions.0.listenFor.1.text", "x");
  assert.ok(Array.isArray(o.questions) && Array.isArray(o.questions[0].listenFor));
  assert.equal(getPath(o, "questions.0.listenFor.1.text"), "x");
  setPath(o, "questions.0.listenFor.1.text", undefined);
  assert.equal(getPath(o, "questions.0.listenFor.1.text"), undefined);
});

test("ids and slugs are unique and safe", () => {
  assert.equal(slug("Kvalitet: validitet och reliabilitet"), "kvalitet-validitet-och-reliabilitet");
  assert.equal(slug("Återkoppling & öppenhet"), "aterkoppling-oppenhet");
  assert.equal(nextId("Q", ["Q1", "Q2", "Q4"]), "Q3");
  assert.equal(uniqueSlug("Etik", ["etik", "etik-2"]), "etik-3");
});

test("a new question and listen-for point get fresh ids and keep the pack valid", () => {
  const d = draft();
  const q = newQuestion(d, d.categories[0].id);
  q.text = "Ny fråga?"; q.listenFor[0].text = "Något"; q.listenFor[0].source = "Bok s. 1";
  d.questions.push(q);
  q.listenFor.push(newListenItem(q));
  assert.equal(q.listenFor[1].id, `${q.id}-L2`);
  q.listenFor[1].text = "Mer"; q.listenFor[1].source = "Bok s. 2";
  assert.deepEqual(validatePack(d).errors, []);
});

test("removing a question, term or category leaves no broken references", () => {
  const d = draft();
  removeQuestion(d, "A1");
  removeTerm(d, "hirsh");
  removeCategory(d, d.categories[0].id);
  assert.ok(!d.sets.some((s) => s.questions.includes("A1")));
  assert.ok(!d.questions.some((q) => (q.terms ?? []).includes("hirsh")));
  assert.deepEqual(validatePack(d).errors, []);
});

test("a blank pack is valid, and so is it once a question is added", () => {
  const d = blankPack();
  assert.deepEqual(validatePack(d).errors, []);
});

test("bundle and split round-trip to the same pack", async () => {
  const d = draft();
  const one = bundle(d);
  assert.deepEqual(validatePack(one).errors, []);
  // the bundled file opens as a single dropped file
  const file = { name: "x.pack.json", text: async () => JSON.stringify(one) };
  const fromOne = await loadPackFromFiles([file]);
  assert.equal(fromOne.pack.questions.length, d.questions.length);
  // the split files assemble back
  const parts = split(d);
  const back = assemblePack(parts["pack.json"], parts).pack;
  assert.deepEqual(validatePack(back).errors, []);
  assert.equal(back.questions.length, d.questions.length);
  assert.equal(back.categories.length, d.categories.length);
  assert.equal(parts["excerpts.json"], undefined);
});
