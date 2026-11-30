# Oral exam practice

A practice tool for oral exams. Two students take turns as examiner and
examinee: timed rounds, a question card with follow-ups, a checklist of what to
listen for, the course's grading criteria, a traffic light per question, and a
summary with a study list grouped by source.

The app is generic. Everything course-specific is in a **course pack** (JSON
files). The first pack is 972G03 Kunskapsbedömning (MTN1), converted from the
v3 prototype. See [docs/HANDOFF.md](docs/HANDOFF.md) for the background and the
roadmap.

## Run it

It is a static site with no dependencies and no build step. Browsers block ES
modules on `file://`, so serve the folder:

```sh
node tools/serve.mjs          # http://localhost:8080
# or
python -m http.server 8080
```

Everything is stored in the browser's `localStorage`: the round in progress,
history, names and packs you open from a file. Nothing is sent anywhere.

## Course packs

```
packs/<course>/
  pack.json        course, exam format (minutes, phases), grade levels
  criteria.json    grading criteria, each tied to one or more levels
  questions.json   sets and questions: followups, listenFor, terms
  terms.json       term bank: definition, scenario, source
```

`packs/index.json` lists the packs that ship with the app. A pack can also be
opened from local files in the app (pick or drop `pack.json` together with its
part files), which keeps private material out of the repo. The parts may also
sit inline in `pack.json`, for a single-file pack.

Schemas for editors are in [schema/](schema/). Before committing a pack, run
the validator. It uses the same checks as the app:

```sh
node tools/validate-pack.mjs              # every pack under packs/
node tools/validate-pack.mjs path/to/pack.json
```

Ids (`pack.id`, question ids, listen-for ids, criterion ids, term ids) are
stable: saved history refers to them. Add new ids rather than reusing old ones.

### Provenance

- `verified: false` marks a listen-for point or term that has not been checked
  against the source. The app shows it with ⚠.
- `scenarioIsOwn: true` marks a scenario as the author's own example, not the
  course material's. Never cite it as a source.
- `own: true` on a listen-for point marks the author's own application.

## How the summary works

- **The examiner's traffic light decides the verdict.** Listen-for points are a
  menu of what a good answer may contain, not requirements.
- **A point left unrated counts as not rated, not as wrong.** The study list
  holds points rated Delvis or Nej, plus every point of a question that got red
  or *pass*.
- **Higher level:** the summary looks for criteria of the top level (from
  `levels`) heard in at least half of the questions.

## What must never be committed

This repo is meant to be public. Only the group's own questions, page
references and term definitions go in. **Never** commit the course's own
material: slides, PDFs, lecture recordings or transcripts, kursdokument. Keep
those in `private/` (ignored by git) or outside the repo. Exported history
(`*-historik.json`) contains classmates' names and is ignored as well.

## Development

```sh
npm test              # node --test, no packages needed (Node 20+)
npm run validate      # validate all bundled packs
```

| Path | What |
| --- | --- |
| `js/app.js` | UI: views, rendering, events |
| `js/pack.js` | Loading, assembling and validating packs (no DOM, shared with tools) |
| `js/summary.js` | Round records, verdict, study list, text export (pure) |
| `js/clock.js` | Phase clock based on timestamps, so it does not drift in a background tab |
| `js/store.js` | `localStorage`, namespaced per pack |
| `js/strings.sv.js` | Every UI string. Copy it to add a language |
| `tools/import-prototype.mjs` | One-off converter from the v3 prototype HTML |
