// Building a round from the question bank. Pure: history in, question ids out.
//
// The weighting is spaced retrieval in its simplest form: what did not stick
// last time comes back sooner, what was just asked waits, what went well comes
// back now and then. History can be narrowed to one examinee, so each person's
// rounds follow their own weak spots.

export const WEIGHTS = { red: 4, yellow: 2.5, never: 1.5, unlit: 1.2, green: 0.6, lastRound: 0.25, roundBefore: 0.5 };

const time = (r) => String(r.finishedAt ?? r.startedAt ?? "");
const sameName = (a, b) => String(a ?? "").trim().toLowerCase() === String(b ?? "").trim().toLowerCase();

/**
 * Per-question history: { asked, last: { light, pass, at }, lights: [...newest first], roundsAgo }.
 * `examinee` narrows to that person's rounds when given (case-insensitive).
 */
export function questionHistory(history, { examinee = "" } = {}) {
  const rounds = history
    .filter((r) => !examinee || sameName(r.examinee, examinee))
    .slice().sort((a, b) => time(b).localeCompare(time(a)));
  const out = new Map();
  rounds.forEach((r, i) => {
    for (const qid of r.questionIds ?? []) {
      const a = r.answers?.[qid];
      const light = a?.pass ? "r" : a?.light || "";
      let h = out.get(qid);
      if (!h) { h = { asked: 0, last: { light, pass: !!a?.pass, at: time(r) }, lights: [], roundsAgo: i }; out.set(qid, h); }
      h.asked++;
      h.lights.push(light);
    }
  });
  return out;
}

/** How likely a question is to be drawn, from its history. */
export function weightOf(h) {
  if (!h) return WEIGHTS.never;
  let w = h.last.light === "r" ? WEIGHTS.red : h.last.light === "y" ? WEIGHTS.yellow : h.last.light === "g" ? WEIGHTS.green : WEIGHTS.unlit;
  if (h.roundsAgo === 0) w *= WEIGHTS.lastRound;
  else if (h.roundsAgo === 1) w *= WEIGHTS.roundBefore;
  return w;
}

/** Why a question was likely to come up, as a short key for the UI. */
export function reasonOf(h) {
  if (!h) return "never";
  if (h.roundsAgo === 0) return "lastRound";
  return { r: "red", y: "yellow", g: "green" }[h.last.light] ?? "unlit";
}

function pickWeighted(items, weightFn, rng) {
  const total = items.reduce((t, x) => t + weightFn(x), 0);
  let r = rng() * total;
  for (const x of items) { r -= weightFn(x); if (r <= 0) return x; }
  return items[items.length - 1];
}

/**
 * Draw `n` question ids. Options:
 *   categories: array of category ids to draw from (null = all)
 *   weighted:   use history weights (else every question is equally likely)
 *   spread:     rotate through the chosen categories, so one does not dominate
 *   history, examinee, rng (Math.random by default), exclude (ids to skip)
 */
export function drawQuestions(pack, opts = {}) {
  const { n = 4, categories = null, weighted = true, spread = true, history = [], examinee = "", rng = Math.random, exclude = [] } = opts;
  const hist = questionHistory(history, { examinee });
  const skip = new Set(exclude);
  let pool = pack.questions.filter((q) => !skip.has(q.id) && (!categories || categories.includes(q.category ?? "")));
  const w = (q) => (weighted ? weightOf(hist.get(q.id)) : 1);
  const picked = [];
  const perCat = new Map();
  while (picked.length < n && pool.length) {
    let candidates = pool;
    if (spread) {
      // Prefer categories with the fewest picks so far
      const cats = [...new Set(pool.map((q) => q.category ?? ""))];
      const least = Math.min(...cats.map((c) => perCat.get(c) ?? 0));
      const open = new Set(cats.filter((c) => (perCat.get(c) ?? 0) === least));
      candidates = pool.filter((q) => open.has(q.category ?? ""));
    }
    const q = pickWeighted(candidates, w, rng);
    picked.push(q.id);
    perCat.set(q.category ?? "", (perCat.get(q.category ?? "") ?? 0) + 1);
    pool = pool.filter((x) => x.id !== q.id);
  }
  return picked;
}
