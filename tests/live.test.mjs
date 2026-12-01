import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Segmenter } from "../js/segmenter.js";
import { splitTranscript, transcriptParts } from "../js/transcript.js";
import { RecordedTime } from "../js/recorder.js";
import { buildPrompt, excerptFor, EXCERPT_LIMITS } from "../js/analysis.js";
import { assemblePack, validatePack, indexPack } from "../js/pack.js";

const RATE = 16000;
/** Synthetic audio: "speech" is a loud tone, a pause is faint noise. */
function audio(spec) {
  const parts = spec.map(([kind, ms]) => {
    const n = Math.round((RATE * ms) / 1000), a = new Float32Array(n);
    for (let i = 0; i < n; i++) a[i] = kind === "s" ? 0.2 * Math.sin((2 * Math.PI * 220 * i) / RATE) : (Math.random() - 0.5) * 0.002;
    return a;
  });
  const out = new Float32Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0; for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}
function run(spec, opts) {
  const segs = [];
  const s = new Segmenter(RATE, (x) => segs.push(x), opts);
  const a = audio(spec);
  // feed in 100 ms blocks, like the AudioWorklet does
  for (let i = 0; i < a.length; i += 1600) s.push(a.slice(i, i + 1600), (i / RATE) * 1000);
  s.flush();
  return segs;
}

test("segments are cut at pauses, with times in the recording", () => {
  const segs = run([["q", 500], ["s", 4000], ["q", 1000], ["s", 3000], ["q", 800]]);
  assert.equal(segs.length, 2);
  assert.ok(segs[0].startMs >= 250 && segs[0].startMs <= 500, `start ${segs[0].startMs}`);
  assert.ok(segs[0].endMs > 4500 && segs[0].endMs < 5500, `end ${segs[0].endMs}`);
  assert.ok(segs[1].startMs > 5000 && segs[1].startMs < 5600, `second start ${segs[1].startMs}`);
  assert.equal(segs[0].samples.length, Math.round(((segs[0].endMs - segs[0].startMs) / 1000) * RATE));
});

test("a short pause inside a short segment does not cut it", () => {
  const segs = run([["s", 1200], ["q", 700], ["s", 1500], ["q", 900]]);
  assert.equal(segs.length, 1);
});

test("long speech without pauses is cut by the maximum length", () => {
  const segs = run([["s", 30000]], { maxSegMs: 10000 });
  assert.ok(segs.length >= 3);
  assert.ok(segs.every((s) => s.endMs - s.startMs <= 10100));
});

test("silence alone never becomes a segment (Whisper would invent text)", () => {
  assert.equal(run([["q", 8000]]).length, 0);
});

test("flush closes the current segment at once", () => {
  const segs = [];
  const s = new Segmenter(RATE, (x) => segs.push(x));
  s.push(audio([["s", 1000]]), 0);
  assert.equal(segs.length, 0);
  s.flush();
  assert.equal(segs.length, 1);
});

test("speaker marks use recorded time and skip repeats", () => {
  const t = new RecordedTime();
  t.resume(0);
  t.speaker("examiner", 5000);
  t.speaker("examiner", 6000);
  t.speaker("examinee", 9000);
  assert.deepEqual(t.speakers, [{ speaker: "examinee", atMs: 0 }, { speaker: "examiner", atMs: 5000 }, { speaker: "examinee", atMs: 9000 }]);
});

test("transcripts split by phase and speaker", () => {
  const ch = (text, start) => ({ text, start, end: null });
  const parts = splitTranscript(
    [ch("Svar ett.", 0), ch("Kan du utveckla?", 6), ch("Ja, för att…", 10), ch("Följdsvar.", 151)],
    [{ phase: "answer", atMs: 0 }, { phase: "followup", atMs: 150000 }],
    [{ speaker: "examinee", atMs: 0 }, { speaker: "examiner", atMs: 5500 }, { speaker: "examinee", atMs: 9500 }],
  );
  assert.deepEqual(parts.map((p) => [p.phase, p.speaker, p.text]), [
    ["answer", "examinee", "Svar ett."],
    ["answer", "examiner", "Kan du utveckla?"],
    ["answer", "examinee", "Ja, för att…"],
    ["followup", "examinee", "Följdsvar."],
  ]);
  // clips recorded before the speaker button existed have no speaker marks
  assert.equal(transcriptParts({ chunks: [ch("a", 0)] }, [], undefined)[0].speaker, "examinee");
});

// ---------------------------------------------------------------- prompt and pack

function pack(extra = {}) {
  const read = (p) => JSON.parse(readFileSync(new URL(p, import.meta.url), "utf8"));
  const pj = read("../packs/972G03/pack.json");
  const files = {}; for (const f of Object.values(pj.files)) files[f] = read(`../packs/972G03/${f}`);
  return assemblePack({ ...pj, ...extra.pack }, { ...files, ...extra.files });
}

test("examiner lines are tagged in the prompt", () => {
  const P = indexPack(pack().pack), q = P.byQ.get("A2");
  const { system, user } = buildPrompt(P, q, [{ label: "Svar", speaker: "examinee", text: "Mitt svar." }, { label: "Svar", speaker: "examiner", text: "Kan du ge ett exempel?" }]);
  assert.match(user, /\[Svar\] Mitt svar\./);
  assert.match(user, /\[Svar · EXAMINER\] Kan du ge ett exempel\?/);
  assert.match(system, /Lines tagged EXAMINER/);
});

test("excerpts come from an optional private file, are capped and never required", () => {
  // no excerpts file present: loads fine, nothing missing
  const plain = pack({ pack: { files: { criteria: "criteria.json", questions: "questions.json", terms: "terms.json", excerpts: "excerpts.json" } } });
  assert.deepEqual(plain.missing, []);
  assert.equal(plain.pack.excerpts, undefined);
  assert.deepEqual(validatePack(plain.pack).errors, []);

  const long = "McMillan visar att ".repeat(200);   // ~3800 characters
  const withEx = pack({
    pack: { files: { criteria: "criteria.json", questions: "questions.json", terms: "terms.json", excerpts: "excerpts.json" } },
    files: { "excerpts.json": { excerpts: { "A2-L1": { text: "Distributiv rättvisa gäller utfallet.", page: "s. 79" }, "A2-L2": long, "Z9-L9": "x" } } },
  });
  const v = validatePack(withEx.pack);
  assert.deepEqual(v.errors, []);
  assert.ok(v.warnings.some((w) => w.includes("Z9-L9")));
  assert.ok(v.warnings.some((w) => w.includes("2000 tecken")));
  const P = indexPack(withEx.pack), q = P.byQ.get("A2");
  assert.equal(excerptFor(P, q.listenFor[0]), "Distributiv rättvisa gäller utfallet.");
  const { user } = buildPrompt(P, q, []);
  assert.match(user, /- id A2-L1: .*\n  <excerpt>Distributiv rättvisa gäller utfallet\.<\/excerpt>/);
  const ex2 = user.match(/<excerpt>(McMillan[\s\S]*?)<\/excerpt>/)[1];
  assert.ok(ex2.length <= EXCERPT_LIMITS.perItem);
  // inline excerpt on the point itself wins
  q.listenFor[0].excerpt = "Eget utdrag.";
  assert.match(buildPrompt(P, q, []).user, /<excerpt>Eget utdrag\.<\/excerpt>/);
});
