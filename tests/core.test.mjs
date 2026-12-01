import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as Clock from "../js/clock.js";
import { assemblePack, validatePack, indexPack } from "../js/pack.js";
import { newRecord, summarize, exportText, sourceKey } from "../js/summary.js";
import S from "../js/strings.sv.js";

const read = (p) => JSON.parse(readFileSync(new URL(p, import.meta.url), "utf8"));
function realPack() {
  const pj = read("../packs/972G03/pack.json");
  const files = {};
  for (const f of Object.values(pj.files)) files[f] = read(`../packs/972G03/${f}`);
  return assemblePack(pj, files).pack;
}

// ---------------------------------------------------------------- clock

const PH = [{ id: "a", label: "Svar", seconds: 150 }, { id: "b", label: "Följd", seconds: 60 }];

test("clock reads wall time, not ticks", () => {
  const c = Clock.newClock();
  Clock.start(c, 0);
  // no tick calls at all for 100 s (a throttled background tab)
  const r = Clock.read(c, PH, 900, 100_000);
  assert.equal(r.phaseLeft, 50);
  assert.equal(r.totalLeft, 800);
});

test("answer phase rolls into follow-up, carrying the extra time", () => {
  const c = Clock.newClock();
  Clock.start(c, 0);
  const ev = Clock.tick(c, PH, 900, 155_000);
  assert.deepEqual(ev, ["phaseEnd"]);
  assert.equal(c.phase, 1);
  assert.equal(Clock.read(c, PH, 900, 155_000).phaseLeft, 55);
});

test("a long sleep fires phaseEnd and overtime once, then goes negative", () => {
  const c = Clock.newClock();
  Clock.start(c, 0);
  assert.deepEqual(Clock.tick(c, PH, 900, 300_000), ["phaseEnd", "overtime"]);
  assert.deepEqual(Clock.tick(c, PH, 900, 301_000), []);
  assert.equal(Clock.read(c, PH, 900, 301_000).phaseLeft, -91);
  assert.equal(Clock.fmt(-91), "−1:31");
});

test("pause stops time; total carries across questions", () => {
  const c = Clock.newClock();
  Clock.start(c, 0);
  Clock.pause(c, 10_000);
  assert.equal(Clock.read(c, PH, 900, 999_000).phaseLeft, 140);
  Clock.resetForQuestion(c, 999_000);
  const r = Clock.read(c, PH, 900, 999_000);
  assert.equal(r.phase, 0); assert.equal(r.phaseLeft, 150); assert.equal(r.totalLeft, 890);
  assert.equal(r.running, false);
});

test("total time fires totalEnd once", () => {
  const c = Clock.newClock();
  Clock.start(c, 0);
  const ev = Clock.tick(c, PH, 60, 61_000);
  assert.ok(ev.includes("totalEnd"));
  assert.ok(!Clock.tick(c, PH, 60, 62_000).includes("totalEnd"));
});

// ---------------------------------------------------------------- pack

test("the bundled 972G03 pack is valid", () => {
  const { errors } = validatePack(realPack());
  assert.deepEqual(errors, []);
});

test("validator fails loudly on broken references", () => {
  const p = structuredClone(realPack());
  p.questions[0].terms.push("finns-inte");
  p.sets[0].questions.push("Z9");
  p.criteria[0].levels = ["XX"];
  p.questions[1].listenFor[0].id = p.questions[0].listenFor[0].id;
  const { errors } = validatePack(p);
  assert.ok(errors.some((e) => e.includes("finns-inte")));
  assert.ok(errors.some((e) => e.includes("Z9")));
  assert.ok(errors.some((e) => e.includes("XX")));
  assert.ok(errors.some((e) => e.includes("flera gånger")));
});

test("missing part files are reported", () => {
  const { missing } = assemblePack({ schemaVersion: 1, files: { questions: "q.json" } }, {});
  assert.deepEqual(missing, ["q.json"]);
});

// ---------------------------------------------------------------- summary

function round() {
  const P = indexPack(realPack());
  const rec = newRecord(P, "A", "Anna", "Bo", 0);
  return { P, rec, A: (i) => rec.answers[rec.questionIds[i]], Q: (i) => P.byQ.get(rec.questionIds[i]) };
}

test("unrated listen-for points are not study gaps in green or yellow questions", () => {
  const { P, rec, A, Q } = round();
  A(0).light = "g";                         // nothing rated at all
  A(1).light = "y"; A(1).listen[Q(1).listenFor[0].id] = "delvis";
  const sum = summarize(P, rec);
  const items = sum.study.flatMap((g) => g.items);
  assert.equal(items.length, 1);
  assert.equal(items[0].v, "delvis");
});

test("red or pass questions put all unrated points on the study list", () => {
  const { P, rec, A, Q } = round();
  A(2).pass = true; A(2).light = "r";
  A(2).listen[Q(2).listenFor[0].id] = "ja";
  const items = summarize(P, rec).study.flatMap((g) => g.items);
  assert.equal(items.length, Q(2).listenFor.length - 1);
  assert.ok(items.every((i) => i.v === "unheard"));
});

test("traffic lights drive the verdict, not listen-for coverage", () => {
  const { P, rec, A, Q } = round();
  for (let i = 0; i < 4; i++) {
    A(i).light = "g";
    Q(i).listenFor.forEach((l) => { A(i).listen[l.id] = "nej"; });   // all listen-for "Nej"
  }
  assert.notEqual(summarize(P, rec).verdict.kind, "belowG");
  A(0).light = "r";
  assert.equal(summarize(P, rec).verdict.kind, "belowG");
});

test("higher-level signal needs the top-level criteria heard in half the questions", () => {
  const { P, rec, A } = round();
  const vg = P.criteria.filter((c) => c.levels.includes("VG"));
  for (let i = 0; i < 4; i++) A(i).light = "g";
  assert.equal(summarize(P, rec).verdict.kind, "pass");
  for (let i = 0; i < 2; i++) vg.forEach((c) => { A(i).criteria[c.id] = "ja"; });
  assert.equal(summarize(P, rec).verdict.kind, "top");
});

test("no lights gives no verdict", () => {
  const { P, rec } = round();
  assert.equal(summarize(P, rec).verdict.kind, "none");
});

test("verdict does not depend on the order of criteria", () => {
  const { P, rec, A } = round();
  for (let i = 0; i < 4; i++) A(i).light = "g";
  const vg = P.criteria.filter((c) => c.levels.includes("VG"));
  for (let i = 0; i < 2; i++) vg.forEach((c) => { A(i).criteria[c.id] = "ja"; });
  const reversed = { ...P, criteria: [...P.criteria].reverse() };
  assert.equal(summarize(reversed, rec).verdict.kind, "top");
});

test("source keys group by work, not by page", () => {
  assert.equal(sourceKey({ source: "McMillan s. 76, matchningstabellen" }), "McMillan");
  assert.equal(sourceKey({ source: "⚠ McMillan s. 107–167, kontrollera i boken" }), "McMillan");
  assert.equal(sourceKey({ source: "Föreläsning Framåtsyftande bedömning 01:18, 36:29" }), "Föreläsning Framåtsyftande bedömning");
  assert.equal(sourceKey({ source: "Föreläsning IUP del 2, 24:32" }), "Föreläsning IUP del 2");
  assert.equal(sourceKey({ source: "Begreppslistan ⚠ · Föreläsning Saklig och rättvis bedömning" }), "Begreppslistan");
  assert.equal(sourceKey({ source: "x", sourceKey: "Egen" }), "Egen");
});

test("text export lists gaps and notes", () => {
  const { P, rec, A, Q } = round();
  A(0).light = "y"; A(0).note = "ingen källa";
  A(0).listen[Q(0).listenFor[1].id] = "nej";
  const text = exportText(P, rec, summarize(P, rec), S);
  assert.match(text, /Examinand: Anna, examinator: Bo/);
  assert.match(text, /saknades: /);
  assert.match(text, /anteckning: ingen källa/);
});

test("durations can be typed as m:ss or as minutes", () => {
  assert.equal(Clock.parseDuration("2:30"), 150);
  assert.equal(Clock.parseDuration(" 1:05 "), 65);
  assert.equal(Clock.parseDuration("3"), 180);
  assert.equal(Clock.parseDuration("2,5"), 150);
  assert.equal(Clock.parseDuration("2.5"), 150);
  assert.equal(Clock.parseDuration("0"), null);
  assert.equal(Clock.parseDuration("2:75"), null);
  assert.equal(Clock.parseDuration("abc"), null);
});
