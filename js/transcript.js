// Pure helpers for transcripts: cleanup and splitting by exam phase.
//
// A stored transcript (on the clip, see audio-store.js):
//   { text, chunks: [{ text, start, end }], model, tier, ms, createdAt, edited? }
// `edited` is the examiner's corrected text, when they changed it. The model's
// own output is kept so the correction can be undone.

// Whisper invents these on silence or noise (subtitle credits from its
// training data). Dropped only when a chunk consists of nothing else.
const PHANTOMS = [
  /^\s*(textning|undertext(er|ning)?)\b.*$/i,
  /^\s*tack för att (ni|du) (tittade|lyssnade|såg)\b.*$/i,
  /^\s*(prenumerera|gilla och prenumerera)\b.*$/i,
  /^\s*thanks? (you )?for watching\b.*$/i,
  /^\s*subtitles? by\b.*$/i,
  /^\s*[.…♪\s]*$/,
];

/**
 * Drop phantom chunks, and runs of the same chunk (a known Whisper loop).
 * Two identical chunks in a row are kept, since people do repeat themselves;
 * the third and later are dropped.
 */
export function cleanChunks(chunks) {
  const out = [];
  let run = 0;
  for (const c of chunks) {
    const text = (c.text ?? "").trim();
    if (PHANTOMS.some((re) => re.test(text))) continue;
    const prev = out[out.length - 1];
    run = prev && prev.text.toLowerCase() === text.toLowerCase() ? run + 1 : 0;
    if (run >= 2) continue;
    out.push({ ...c, text });
  }
  return out;
}

/** Which mark applies at `sec` seconds. A chunk starting within half a second of a mark belongs to it. */
function markAt(marks, key, sec) {
  if (!marks?.length) return null;
  const ms = [...marks].sort((x, y) => x.atMs - y.atMs);
  if (sec === null || sec === undefined) return ms[0][key];
  let v = ms[0][key];
  for (const m of ms) if (sec * 1000 + 500 >= m.atMs) v = m[key];
  return v;
}

/**
 * Group chunks by exam phase and by speaker. `marks` are [{ phase, atMs }],
 * `speakers` are [{ speaker: "examinee" | "examiner", atMs }], both in the
 * clip's recorded time. Neighbours with the same phase and speaker merge.
 * Returns [{ phase, speaker, text }].
 */
export function splitTranscript(chunks, marks, speakers) {
  const parts = [];
  for (const c of chunks) {
    const phase = markAt(marks, "phase", c.start);
    const speaker = markAt(speakers, "speaker", c.start) ?? "examinee";
    const last = parts[parts.length - 1];
    if (last && last.phase === phase && last.speaker === speaker) last.text += " " + c.text;
    else parts.push({ phase, speaker, text: c.text });
  }
  return parts.map((p) => ({ ...p, text: p.text.replace(/\s+/g, " ").trim() })).filter((p) => p.text);
}

/** Phases only (kept for callers that do not care about speakers). */
export function splitByPhase(chunks, marks) {
  const parts = [];
  for (const p of splitTranscript(chunks, marks, null)) {
    const last = parts[parts.length - 1];
    if (last && last.phase === p.phase) last.text += " " + p.text;
    else parts.push({ phase: p.phase, text: p.text });
  }
  return parts;
}

/** The text to show and export: the examiner's correction if there is one. */
export function transcriptText(t) {
  if (!t) return "";
  if (typeof t.edited === "string") return t.edited;
  return t.chunks?.length ? t.chunks.map((c) => c.text).join(" ").replace(/\s+/g, " ").trim() : (t.text ?? "").trim();
}

/**
 * Text split by phase and speaker, as [{ phase, speaker, text }]. An edited
 * transcript has no timestamps any more, so it comes back as one part.
 */
export function transcriptParts(t, marks, speakers) {
  if (!t) return [];
  if (typeof t.edited === "string") return t.edited.trim() ? [{ phase: null, speaker: "examinee", text: t.edited.trim() }] : [];
  if (t.chunks?.length) return splitTranscript(t.chunks, marks, speakers);
  return t.text?.trim() ? [{ phase: null, speaker: "examinee", text: t.text.trim() }] : [];
}
