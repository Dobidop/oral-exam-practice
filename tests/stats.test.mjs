import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { assemblePack, indexPack } from "../js/pack.js";
import { computeStats, examinees } from "../js/stats.js";

function pack() {
  const read = (p) => JSON.parse(readFileSync(new URL(p, import.meta.url), "utf8"));
  const pj = read("../packs/972G03/pack.json");
  const files = {}; for (const f of Object.values(pj.files)) files[f] = read(`../packs/972G03/${f}`);
  return indexPack(assemblePack(pj, files).pack);
}
const round = (examinee, at, answers) => ({
  packId: "972G03-mtn1", examinee, finishedAt: at, setName: "Slumpad runda", questionIds: Object.keys(answers),
  answers: Object.fromEntries(Object.entries(answers).map(([k, v]) => [k, { light: "", pass: false, note: "", listen: {}, criteria: {}, terms: {}, ...v }])),
});

const H = [
  round("Anna", "2026-11-28", { A1: { light: "r" }, A2: { light: "g", criteria: { kalla: "ja" } } }),
  round("Bo", "2026-11-29", { A1: { light: "g" } }),
  round("anna", "2026-11-30", { A1: { pass: true }, A3: { light: "y", criteria: { kalla: "delvis" }, listen: { "A3-L1": "nej" } } }),
];

test("examinees are counted case-insensitively", () => {
  assert.deepEqual(examinees(H), [{ name: "Anna", rounds: 2 }, { name: "Bo", rounds: 1 }]);
});

test("per-person stats count lights, categories, criteria and study sources", () => {
  const P = pack();
  const s = computeStats(P, H, { examinee: "Anna" });
  assert.equal(s.rounds, 2);
  assert.deepEqual({ g: s.lights.g, y: s.lights.y, r: s.lights.r }, { g: 1, y: 1, r: 2 });   // A1 red twice (once by pass)
  assert.equal(s.timeline.length, 2);
  assert.equal(s.questions[0].q.id, "A1");                  // red most recently, so first
  assert.deepEqual(s.questions[0].lights, ["r", "r"]);      // newest first
  const kalla = s.criteria.find((c) => c.c.id === "kalla");
  assert.deepEqual([kalla.score, kalla.rated], [1.5, 2]);
  assert.ok(s.sources.length > 0);                           // the red/pass question puts its points on the study list
  assert.equal(s.neverAsked, P.questions.length - 3);
  assert.equal(s.categories.reduce((n, c) => n + c.asked, 0), 4);
});

test("everyone's stats include all rounds", () => {
  assert.equal(computeStats(pack(), H).rounds, 3);
});
