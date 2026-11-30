import { test } from "node:test";
import assert from "node:assert/strict";
import { RecordedTime, pickMimeType, extensionFor } from "../js/recorder.js";

test("recorded time excludes pauses", () => {
  const t = new RecordedTime();
  t.resume(0); t.pause(10_000);       // 10 s
  t.resume(50_000); t.pause(55_000);  // +5 s, the 40 s pause is not counted
  assert.equal(t.ms, 15_000);
  assert.equal(t.at(99_999), 15_000);
});

test("phase marks use recorded time, skip repeats and keep the newer mark at the same moment", () => {
  const t = new RecordedTime();
  t.resume(1000);
  t.mark("answer", 1000);
  t.mark("answer", 2000);             // same phase again: ignored
  t.pause(31_000);                    // 30 s recorded
  t.resume(100_000);
  t.mark("followup", 100_000);        // at 30 s of audio, not 99 s of wall time
  assert.deepEqual(t.marks, [{ phase: "answer", atMs: 0 }, { phase: "followup", atMs: 30_000 }]);
  t.mark("followup2", 100_000);
  assert.deepEqual(t.marks.at(-1), { phase: "followup2", atMs: 30_000 });
  assert.equal(t.marks.length, 2);
});

test("a back-dated mark before the last resume does not go negative", () => {
  const t = new RecordedTime();
  t.resume(1000);
  assert.equal(t.at(500), 0);
});

test("format choice prefers Opus in WebM, falls back to MP4 (Safari)", () => {
  assert.equal(pickMimeType(() => true), "audio/webm;codecs=opus");
  assert.equal(pickMimeType((m) => m.startsWith("audio/mp4")), "audio/mp4;codecs=mp4a.40.2");
  assert.equal(pickMimeType(() => false), "");
  assert.equal(extensionFor("audio/mp4"), "m4a");
  assert.equal(extensionFor("audio/webm;codecs=opus"), "webm");
});
