import { test } from "node:test";
import assert from "node:assert/strict";
import { questionHistory, weightOf, drawQuestions, reasonOf, WEIGHTS } from "../js/draw.js";

const pack = {
  questions: [
    { id: "a1", category: "A" }, { id: "a2", category: "A" }, { id: "a3", category: "A" },
    { id: "b1", category: "B" }, { id: "b2", category: "B" },
    { id: "c1", category: "C" },
  ],
};
const round = (examinee, at, answers) => ({ examinee, finishedAt: at, questionIds: Object.keys(answers), answers: Object.fromEntries(Object.entries(answers).map(([k, v]) => [k, typeof v === "string" ? { light: v } : v])) });

/** A seeded generator so draws are repeatable in tests. */
function rng(seed = 1) { return () => ((seed = (seed * 16807) % 2147483647) / 2147483647); }

test("history is per question, newest first, and can be narrowed to one person", () => {
  const h = [round("Anna", "2026-12-01", { a1: "r", b1: "g" }), round("Bo", "2026-12-02", { a1: "g" }), round("anna", "2026-12-03", { a1: { pass: true } })];
  const all = questionHistory(h);
  assert.equal(all.get("a1").asked, 3);
  assert.equal(all.get("a1").last.light, "r");          // the pass on 12-03
  assert.equal(all.get("a1").roundsAgo, 0);
  const anna = questionHistory(h, { examinee: "ANNA " });
  assert.equal(anna.get("a1").asked, 2);
  assert.equal(anna.get("b1").roundsAgo, 1);
});

test("weights favour what did not stick and rest what was just asked", () => {
  assert.equal(weightOf(undefined), WEIGHTS.never);
  const old = (light, roundsAgo = 5) => ({ last: { light }, roundsAgo });
  assert.ok(weightOf(old("r")) > weightOf(old("y")));
  assert.ok(weightOf(old("y")) > weightOf(undefined));
  assert.ok(weightOf(undefined) > weightOf(old("g")));
  assert.ok(weightOf(old("r", 0)) < weightOf(old("r", 1)));
  assert.equal(reasonOf(old("r", 0)), "lastRound");
  assert.equal(reasonOf(old("y")), "yellow");
});

test("a draw returns distinct questions from the chosen categories", () => {
  const ids = drawQuestions(pack, { n: 3, categories: ["A", "B"], rng: rng(7) });
  assert.equal(ids.length, 3);
  assert.equal(new Set(ids).size, 3);
  assert.ok(ids.every((id) => !id.startsWith("c")));
});

test("spread rotates through categories before repeating one", () => {
  for (let s = 1; s < 20; s++) {
    const ids = drawQuestions(pack, { n: 3, spread: true, weighted: false, rng: rng(s) });
    assert.deepEqual(new Set(ids.map((id) => id[0])), new Set(["a", "b", "c"]));
  }
});

test("asking for more than the pool gives the whole pool", () => {
  assert.equal(drawQuestions(pack, { n: 10, categories: ["B"] }).length, 2);
});

test("over many draws, red questions come up far more often than green ones", () => {
  const h = [round("Anna", "2026-11-01", { a1: "r", a2: "g" })];
  const count = { a1: 0, a2: 0 };
  const r = rng(3);
  for (let i = 0; i < 2000; i++) {
    const [id] = drawQuestions(pack, { n: 1, categories: ["A"], spread: false, history: h, examinee: "Anna", rng: r }).filter((x) => x === "a1" || x === "a2");
    if (id) count[id]++;
  }
  assert.ok(count.a1 > count.a2 * 4, JSON.stringify(count));
});

test("excluded ids are never drawn (used to swap out one question)", () => {
  const ids = drawQuestions(pack, { n: 5, exclude: ["a1", "b1"], rng: rng(2) });
  assert.ok(!ids.includes("a1") && !ids.includes("b1"));
});
