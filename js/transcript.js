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

/**
 * Group chunks by the phase that was running when each chunk started.
 * `marks` are [{ phase, atMs }] from the recorder, in recorded time.
 * Returns [{ phase, text }] in order, merging neighbours of the same phase.
 */
export function splitByPhase(chunks, marks) {
  const ms = [...(marks ?? [])].sort((a, b) => a.atMs - b.atMs);
  const phaseAt = (sec) => {
    if (!ms.length || sec === null || sec === undefined) return ms[0]?.phase ?? null;
    // A chunk that starts within half a second of a mark belongs to the new phase
    let p = ms[0].phase;
    for (const m of ms) if (sec * 1000 + 500 >= m.atMs) p = m.phase;
    return p;
  };
  const parts = [];
  for (const c of chunks) {
    const phase = phaseAt(c.start);
    const last = parts[parts.length - 1];
    if (last && last.phase === phase) last.text += " " + c.text;
    else parts.push({ phase, text: c.text });
  }
  return parts.map((p) => ({ ...p, text: p.text.replace(/\s+/g, " ").trim() })).filter((p) => p.text);
}

/** The text to show and export: the examiner's correction if there is one. */
export function transcriptText(t) {
  if (!t) return "";
  if (typeof t.edited === "string") return t.edited;
  return t.chunks?.length ? t.chunks.map((c) => c.text).join(" ").replace(/\s+/g, " ").trim() : (t.text ?? "").trim();
}

/**
 * Text split by phase, as [{ phase, text }]. An edited transcript has no
 * timestamps any more, so it comes back as one part with phase null.
 */
export function transcriptParts(t, marks) {
  if (!t) return [];
  if (typeof t.edited === "string") return t.edited.trim() ? [{ phase: null, text: t.edited.trim() }] : [];
  if (t.chunks?.length) return splitByPhase(t.chunks, marks);
  return t.text?.trim() ? [{ phase: null, text: t.text.trim() }] : [];
}
