// Statistics over finished rounds, for everyone or one examinee. Pure.

import { summarize } from "./summary.js";

const time = (r) => String(r.finishedAt ?? r.startedAt ?? "");
const sameName = (a, b) => String(a ?? "").trim().toLowerCase() === String(b ?? "").trim().toLowerCase();
const lightOf = (a) => (a?.pass ? "r" : a?.light || "");
const VALUE = { ja: 1, delvis: 0.5, nej: 0 };

/** Distinct examinee names with their number of rounds, most active first. */
export function examinees(history) {
  const m = new Map();
  for (const r of history) {
    const name = String(r.examinee ?? "").trim();
    if (!name) continue;
    const key = name.toLowerCase();
    const e = m.get(key) ?? { name, rounds: 0 };
    e.rounds++; m.set(key, e);
  }
  return [...m.values()].sort((a, b) => b.rounds - a.rounds || a.name.localeCompare(b.name, "sv"));
}

export function computeStats(pack, history, { examinee = "" } = {}) {
  const rounds = history.filter((r) => r.packId === pack.id && (!examinee || sameName(r.examinee, examinee)))
    .slice().sort((a, b) => time(a).localeCompare(time(b)));
  const empty = () => ({ g: 0, y: 0, r: 0, none: 0, asked: 0 });
  const lights = empty();
  const byCat = new Map(pack.categories.map((c) => [c.id, { id: c.id, label: c.label, ...empty() }]));
  const byQ = new Map();
  const crit = new Map(pack.criteria.map((c) => [c.id, { c, score: 0, rated: 0 }]));
  const sources = new Map();
  const timeline = [];

  for (const r of rounds) {
    const perRound = empty();
    for (const qid of r.questionIds ?? []) {
      const q = pack.byQ.get(qid);
      if (!q) continue;   // question removed from the pack since
      const a = r.answers?.[qid];
      const l = lightOf(a) || "none";
      lights[l]++; lights.asked++; perRound[l]++; perRound.asked++;
      const cat = byCat.get(q.category);
      if (cat) { cat[l]++; cat.asked++; }
      const qs = byQ.get(qid) ?? { q, lights: [], asked: 0 };
      qs.lights.unshift(l); qs.asked++; byQ.set(qid, qs);
      for (const [cid, v] of Object.entries(a?.criteria ?? {})) {
        const c = crit.get(cid);
        if (c && v in VALUE) { c.score += VALUE[v]; c.rated++; }
      }
    }
    // Sources from each round's study list
    for (const g of summarize(pack, r).study) sources.set(g.source, (sources.get(g.source) ?? 0) + g.items.length);
    timeline.push({ at: time(r), name: r.setName, examinee: r.examinee, ...perRound });
  }

  // Questions ordered by how they went most recently: red first, then yellow
  const rank = { r: 0, y: 1, none: 2, g: 3 };
  const questions = [...byQ.values()].sort((a, b) => rank[a.lights[0]] - rank[b.lights[0]] || b.asked - a.asked);

  return {
    rounds: rounds.length,
    lights,
    timeline,
    categories: [...byCat.values()].filter((c) => c.asked),
    questions,
    neverAsked: pack.questions.filter((q) => !byQ.has(q.id)).length,
    criteria: [...crit.values()].filter((c) => c.rated),
    sources: [...sources.entries()].map(([source, count]) => ({ source, count })).sort((a, b) => b.count - a.count),
  };
}
