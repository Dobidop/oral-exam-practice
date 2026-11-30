#!/usr/bin/env node
// One-off converter: reads the v3 prototype (a single HTML file with the course
// content as JS object literals) and writes a course pack in the new format.
//
//   node tools/import-prototype.mjs <prototype.html> <out-dir>
//
// The prototype's data block is evaluated in an isolated vm context with no
// globals, so nothing in it can touch the file system or network.

import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import vm from "node:vm";

const [, , src, outDir] = process.argv;
if (!src || !outDir) {
  console.error("Usage: node tools/import-prototype.mjs <prototype.html> <out-dir>");
  process.exit(2);
}

const html = readFileSync(src, "utf8");
const start = html.indexOf("const GENERAL");
const end = html.indexOf("const PHASES");
if (start < 0 || end < 0) throw new Error("Could not find the data block (GENERAL … PHASES) in " + src);
const code = html.slice(start, end) + "\n;({GENERAL, SETS, BEGCAT, BEG, BEGQ})";
const { GENERAL, SETS, BEGCAT, BEG, BEGQ } = vm.runInNewContext(code, Object.create(null), { timeout: 2000 });

// The prototype attaches BEGQ to questions after the data block; repeat that here.
for (const [k, arr] of Object.entries(BEGQ)) arr.forEach((b, i) => {
  if (SETS[k]?.qs[i] && !SETS[k].qs[i].beg) SETS[k].qs[i].beg = b;
});

const unverified = (s) => /⚠/.test(s);

// ---- criteria: level comes from the code prefix (G2 → G, VG3 → VG)
const criteria = GENERAL.map((g) => {
  const codes = g.c.split("·").map((s) => s.trim()).filter(Boolean);
  const levels = [...new Set(codes.map((c) => c.match(/^[A-Za-z]+/)[0].toUpperCase()))];
  return { id: g.id, short: g.k, text: g.t, codes, levels };
});

// ---- terms
const terms = Object.entries(BEG).map(([id, b]) => ({
  id,
  term: b.t,
  category: BEGCAT[b.c],
  definition: b.d,
  scenario: b.ex,
  scenarioIsOwn: true,
  source: b.s,
  verified: !(unverified(b.s) || unverified(b.d) || unverified(b.ex)),
}));
const termIds = new Set(terms.map((t) => t.id));

// ---- sets and questions, with stable ids (A1, A2 … and A1-L1 …)
const groupLabels = {
  1: "Omgång 1: era svaga områden",
  2: "Omgång 2: hela kursen, jämnare fördelat",
  3: "Omgång 3: nya frågor, nya områden",
};
const groupsUsed = new Set();
const sets = [];
const questions = [];
for (const [setId, s] of Object.entries(SETS)) {
  const group = s.omg || 1;
  groupsUsed.add(group);
  const qids = [];
  s.qs.forEach((q, i) => {
    const id = `${setId}${i + 1}`;
    qids.push(id);
    const missing = (q.beg || []).filter((t) => !termIds.has(t));
    if (missing.length) console.warn(`${id}: unknown term ids ${missing.join(", ")}`);
    questions.push({
      id,
      part: q.del,
      objectives: q.lm,
      text: q.text,
      followups: q.follow.map((text) => ({ text })),
      listenFor: q.listen.map((l, j) => ({
        id: `${id}-L${j + 1}`,
        text: l.t,
        source: l.s,
        ...(unverified(l.s) || unverified(l.t) ? { verified: false } : {}),
        ...(/^Egen tillämpning/i.test(l.s) ? { own: true } : {}),
      })),
      terms: q.beg || [],
    });
  });
  sets.push({ id: setId, name: s.name, focus: s.focus, group, questions: qids });
}
const setGroups = [...groupsUsed].sort().map((g) => ({ id: g, label: groupLabels[g] || `Omgång ${g}` }));

const pack = {
  $schema: "../../schema/pack.schema.json",
  schemaVersion: 1,
  id: "972G03-mtn1",
  version: "1.0.0",
  title: "Övningsmunta 972G03",
  subtitle: "MTN1 · 15 minuter per examinand, alltså halva den riktiga muntan",
  language: "sv",
  course: { code: "972G03", name: "Kunskapsbedömning" },
  exam: {
    name: "MTN1",
    minutesPerExaminee: 15,
    phases: [
      { id: "answer", label: "Svar", seconds: 150 },
      { id: "followup", label: "Följdfråga", seconds: 60 },
    ],
  },
  levels: [
    { id: "G", label: "Godkänt" },
    { id: "VG", label: "Väl godkänt" },
  ],
  generalFollowups: [
    "Varför är det så?",
    "Ge ett konkret exempel.",
    "Vad blir konsekvensen för eleven?",
  ],
  termsNote:
    "Förklaringarna bygger på begreppskorten och källan står under. Scenarierna är författarens egna exempel, inte bokens, så citera aldrig dem som källa.",
  files: { criteria: "criteria.json", questions: "questions.json", terms: "terms.json" },
};

mkdirSync(outDir, { recursive: true });
const write = (name, obj) => writeFileSync(join(outDir, name), JSON.stringify(obj, null, 2) + "\n", "utf8");
write("pack.json", pack);
write("criteria.json", { $schema: "../../schema/criteria.schema.json", criteria });
write("questions.json", { $schema: "../../schema/questions.schema.json", setGroups, sets, questions });
write("terms.json", { $schema: "../../schema/terms.schema.json", terms });

const listenN = questions.reduce((n, q) => n + q.listenFor.length, 0);
console.log(
  `Wrote ${outDir}: ${criteria.length} criteria, ${sets.length} sets, ${questions.length} questions, ` +
  `${listenN} listen-for points, ${terms.length} terms ` +
  `(${terms.filter((t) => !t.verified).length} terms and ${questions.flatMap((q) => q.listenFor).filter((l) => l.verified === false).length} points marked unverified)`
);
