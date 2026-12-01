// Round records and the summary computed from them. Pure functions, no DOM.
//
// A record is what gets saved to history. Answers are keyed by question,
// listen-for, criterion and term ids, so reordering a pack never shifts them.
//
// Rules (from real use of the prototype):
// - The examiner's traffic light drives the verdict. Listen-for is a menu and
//   only reports coverage.
// - A rating left empty means "not rated", never "wrong". Only Delvis/Nej go
//   to the study list, plus every point of a question that got red or pass.

export const RATINGS = ["ja", "delvis", "nej"];
const VALUE = { ja: 1, delvis: 0.5, nej: 0 };

/**
 * A new round. `source` is a set id, or { questionIds, name, kind } for a
 * round drawn from or picked in the question bank.
 */
export function newRecord(pack, source, examinee, examiner, now = Date.now()) {
  const set = typeof source === "string" ? pack.bySet.get(source) : null;
  const questionIds = set ? [...set.questions] : [...source.questionIds];
  return {
    id: now.toString(36) + Math.random().toString(36).slice(2, 6),
    packId: pack.id,
    packVersion: pack.version ?? null,
    packTitle: pack.title,
    setId: set ? set.id : null,
    setName: set ? set.name : source.name,
    kind: set ? "set" : source.kind ?? "pick",
    questionIds,
    examinee, examiner,
    startedAt: new Date(now).toISOString(),
    finishedAt: null,
    recording: null,   // { consentAt, stopped } when the examinee agreed to recording
    answers: Object.fromEntries(questionIds.map((id) => [id, emptyAnswer()])),
  };
}

export function emptyAnswer() {
  return { light: "", pass: false, note: "", listen: {}, criteria: {}, terms: {} };
}

/** Short source name for grouping the study list: "McMillan s. 76" → "McMillan". */
export function sourceKey(item) {
  if (item.sourceKey) return item.sourceKey;
  return String(item.source ?? "")
    .replace(/⚠/g, "")
    .split(/,|·/)[0]
    .replace(/\s+s\.\s*\d.*$/, "")
    .replace(/\s+\d{1,2}:\d{2}.*$/, "")
    .replace(/\s+/g, " ")
    .trim() || "Utan källa";
}

export function summarize(pack, rec) {
  const qs = rec.questionIds.map((id) => pack.byQ.get(id)).filter(Boolean);
  const missingQuestions = rec.questionIds.length - qs.length;
  const ans = (q) => rec.answers[q.id] ?? emptyAnswer();
  const lightOf = (a) => (a.pass ? "r" : a.light);

  // per question
  const perQuestion = qs.map((q, i) => {
    const a = ans(q);
    const c = { ja: 0, delvis: 0, nej: 0, unrated: 0 };
    q.listenFor.forEach((l) => { c[a.listen[l.id] || "unrated"]++; });
    return { n: i + 1, q, a, light: lightOf(a), counts: c };
  });

  const lights = { g: 0, y: 0, r: 0, none: 0 };
  perQuestion.forEach((p) => { lights[p.light || "none"]++; });

  // criteria coverage. Score over the questions where it was rated; the level
  // signal below needs positive evidence, so there it is measured against all questions.
  const criteria = pack.criteria.map((cr) => {
    let score = 0, rated = 0;
    perQuestion.forEach(({ a }) => {
      const r = a.criteria[cr.id];
      if (r) { rated++; score += VALUE[r]; }
    });
    return { c: cr, score, rated };
  });

  // verdict
  const lit = perQuestion.filter((p) => p.light);
  let verdict;
  if (!lit.length) verdict = { kind: "none" };
  else if (lights.r > 0 || lights.g < lit.length / 2) {
    verdict = { kind: "belowG", weak: lit.filter((p) => p.light !== "g").map((p) => ({ n: p.n, light: p.light })) };
  } else {
    const top = pack.levels.length >= 2 ? pack.levels[pack.levels.length - 1].id : null;
    const topCrit = top ? criteria.filter((x) => x.c.levels.includes(top)) : [];
    const strong = topCrit.filter((x) => x.score >= qs.length / 2);
    const weakTop = topCrit.filter((x) => x.score < qs.length / 2).map((x) => x.c);
    verdict = topCrit.length && strong.length / topCrit.length >= 0.75
      ? { kind: "top", weakTop }
      : { kind: "pass", weakTop };
  }
  verdict.lights = lights;
  verdict.unlit = lights.none;

  // study list grouped by source
  const groups = new Map();
  perQuestion.forEach(({ n, q, a, light }) => {
    q.listenFor.forEach((l) => {
      const r = a.listen[l.id];
      let v = null;
      if (r === "delvis" || r === "nej") v = r;
      else if (!r && light === "r") v = "unheard";
      if (!v) return;
      const k = sourceKey(l);
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push({ item: l, v, n, qid: q.id });
    });
  });
  const study = [...groups.entries()]
    .map(([source, items]) => ({ source, items }))
    .sort((x, y) => y.items.length - x.items.length || x.source.localeCompare(y.source, "sv"));

  // terms not used
  const unusedTerms = [];
  perQuestion.forEach(({ q, a }) => (q.terms ?? []).forEach((t) => {
    if (!a.terms[t] && !unusedTerms.includes(t)) unusedTerms.push(t);
  }));

  return { perQuestion, lights, criteria, verdict, study, unusedTerms, missingQuestions };
}

/**
 * Plain-text version for pasting into a chat. `transcripts`, when given, maps
 * question id to [{ label, text }] and adds what the examinee said.
 */
export function exportText(pack, rec, sum, S, { transcripts = null } = {}) {
  const word = { ja: S.ja, delvis: S.delvis, nej: S.nej };
  const lines = [S.txHeader(pack.title, rec.setName, rec.examinee, rec.examiner)];
  sum.perQuestion.forEach(({ n, q, a, light }) => {
    lines.push(`\n${n}. [${a.pass ? S.passName.toUpperCase() : S.lightName[light]}] ${q.text}`);
    q.listenFor.forEach((l) => {
      const r = a.listen[l.id];
      if (r === "delvis" || r === "nej") lines.push(`   - ${r === "delvis" ? S.txPartial : S.txMissing}: ${l.text} (${l.source})`);
      else if (!r && light === "r") lines.push(`   - ${S.txNotHeard}: ${l.text} (${l.source})`);
    });
    const qt = q.terms ?? [];
    if (qt.length) {
      const name = (t) => pack.byTerm.get(t)?.term ?? t;
      const used = qt.filter((t) => a.terms[t]);
      const unused = qt.filter((t) => !a.terms[t]).map(name).join(", ");
      lines.push("   " + S.txTerms(used.length, qt.length, unused));
    }
    const rated = pack.criteria.filter((c) => a.criteria[c.id]);
    if (rated.length) lines.push(`   ${S.txCriteria}: ` + rated.map((c) => `${c.short} ${word[a.criteria[c.id]].toLowerCase()}`).join(", "));
    if (a.note) lines.push(`   ${S.txNote}: ${a.note}`);
    for (const t of transcripts?.get(q.id) ?? []) {
      const tag = [t.label?.toLowerCase(), t.speaker === "examiner" ? S.txExaminerSuffix.replace(/^,\s*/, "") : ""].filter(Boolean).join(", ");
      lines.push(`   ${S.txTranscript}${tag ? ` (${tag})` : ""}: ${t.text}`);
    }
  });
  if (sum.study.length) {
    lines.push("\n" + S.txStudy);
    sum.study.forEach((g) => lines.push(`- ${g.source}: ${S.points(g.items.length)}`));
  }
  return lines.join("\n");
}
