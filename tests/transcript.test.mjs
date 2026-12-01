import { test } from "node:test";
import assert from "node:assert/strict";
import { cleanChunks, splitByPhase, transcriptText, transcriptParts } from "../js/transcript.js";
import { defaultModel, ASR_MODELS } from "../js/config.js";
import { indexPack, assemblePack } from "../js/pack.js";
import { newRecord, summarize, exportText } from "../js/summary.js";
import S from "../js/strings.sv.js";
import { readFileSync } from "node:fs";

const ch = (text, start, end = null) => ({ text, start, end });

test("phantom subtitle credits are dropped, real speech kept", () => {
  const out = cleanChunks([ch(" Formativ bedömning är", 0), ch(" Textning.nu", 5), ch("Tack för att ni tittade!", 9), ch(" ...", 12)]);
  assert.deepEqual(out.map((c) => c.text), ["Formativ bedömning är"]);
});

test("a repeated chunk is kept once more, a loop is cut", () => {
  const out = cleanChunks([ch("ja", 0), ch("Ja", 1), ch("ja", 2), ch("ja", 3), ch("och sedan", 4)]);
  assert.deepEqual(out.map((c) => c.text), ["ja", "Ja", "och sedan"]);
});

test("chunks are split by the phase running when they start", () => {
  const marks = [{ phase: "answer", atMs: 0 }, { phase: "followup", atMs: 150_000 }];
  const parts = splitByPhase([ch("Del ett.", 0), ch("Del två.", 80), ch("Följdsvar.", 149.7), ch("Mer.", 160)], marks);
  assert.deepEqual(parts, [
    { phase: "answer", text: "Del ett. Del två." },
    { phase: "followup", text: "Följdsvar. Mer." },   // 149.7 s is within half a second of the mark
  ]);
});

test("a clip that started in the follow-up has only that phase", () => {
  assert.deepEqual(splitByPhase([ch("Hej.", 0)], [{ phase: "followup", atMs: 0 }]), [{ phase: "followup", text: "Hej." }]);
});

test("missing timestamps or marks do not throw", () => {
  assert.deepEqual(splitByPhase([ch("a", null)], []), [{ phase: null, text: "a" }]);
});

test("an examiner's correction wins over the model's text, and has no phases", () => {
  const t = { text: "fel", chunks: [ch("fel", 0)], edited: "rätt" };
  assert.equal(transcriptText(t), "rätt");
  assert.deepEqual(transcriptParts(t, [{ phase: "answer", atMs: 0 }]), [{ phase: null, speaker: "examinee", text: "rätt" }]);
  delete t.edited;
  assert.equal(transcriptText(t), "fel");
});

test("Swedish packs default to KB-Whisper, others to multilingual Whisper", () => {
  assert.equal(defaultModel("sv"), "kb-base");
  assert.equal(defaultModel("en"), "whisper-base");
  assert.ok(ASR_MODELS.every((m) => m.dtype.cpu && m.dtype.gpu && m.dtype.gpuF16));
});

test("text export includes transcripts only when asked", () => {
  const read = (p) => JSON.parse(readFileSync(new URL(p, import.meta.url), "utf8"));
  const pj = read("../packs/972G03/pack.json");
  const files = {}; for (const f of Object.values(pj.files)) files[f] = read(`../packs/972G03/${f}`);
  const P = indexPack(assemblePack(pj, files).pack);
  const rec = newRecord(P, "A", "Anna", "Bo", 0);
  const sum = summarize(P, rec);
  const transcripts = new Map([["A1", [{ label: "Svar", text: "Hirsh visar att målen ofta är vaga." }]]]);
  assert.doesNotMatch(exportText(P, rec, sum, S), /transkription/);
  assert.match(exportText(P, rec, sum, S, { transcripts }), /transkription \(svar\): Hirsh visar att målen ofta är vaga\./);
});
