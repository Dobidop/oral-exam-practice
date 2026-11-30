# Mock-exam tool: handoff brief for a new project

Written from the study vault for a fresh, programmer-focused session. Copy this
file into the new repo as the starting brief. Nothing here is built yet beyond
the v3 prototype below.

## What exists

- **Prototype:** `99-Tools/mock-munta/972G03-ovningsmunta.html` (in the vault repo),
  ~1100 lines, one file, no dependencies, state in `localStorage`. Also
  published as `claude.ai/artifact/DkEHQcGntALnsKyEYdwatP` (v3).
- Used by two students the day before the 972G03 *muntlig examination* (MTN1,
  30 min, two examinands, three course parts). Both wanted it for later courses.
- Question content for that course: `10-Courses/972G03-Kunskapsbedomning/Seminars/2026-11-23-munta-ovningsfragor.md`
  (~90 questions in banks, each with följdfrågor and *Underlag* = source + page).
- The simpler earlier form is the `/examiner` slash command
  (`.claude/commands/examiner.md`): quiz or grade against the kursplan's
  lärandemål, never supplies the answer.

## How the prototype works (keep these, they were tested in real use)

1. **Roles.** Examinator and examinand, swappable mid-round.
2. **Timed rounds.** 2:30 answer + 1:00 följdfråga per question, 15 min per
   person (half of the real 30 min). Beep on phase end, overtime shown in red.
3. **Question card** with follow-ups from the question's own list plus a general
   list ("Varför är det så?", "Ge ett konkret exempel", "Vad blir konsekvensen för eleven?" …).
4. **Lyssna efter.** Per question, points the examiner listens for, each with a
   source and page, rated Ja / Delvis / Nej.
5. **Grade criteria checklist.** The course's own G/VG criteria (7 rows for MTN1,
   each tagged G2, VG3 etc.), rated the same way.
6. **Traffic light** per question (grön/gul/röd) and a **pass** flag.
7. **Begrepp checklist.** Terms the examinand should use; tapping one shows
   definition, a scenario, and källa. Searchable begreppsbank on the start page.
8. **Summary.** Per-question table, coverage meters, a *Läs på* list grouped by
   source, and a text block to paste back to Claude. Finished rounds saved in history.

Data in the prototype is hard-coded JS objects: `GENERAL` (criteria), `SETS`
(questions with `del`, `lm`, `text`, `follow[]`, `listen[{t,s}]`), `BEG` (terms
with `c` category, `d` definition, `ex` scenario, `s` källa), `BEGQ` (which terms
belong to which question).

## Lessons from real use (these change the design)

- **Lyssna efter is a menu, not a checklist of requirements.** The automatic
  verdict scored answers as failing that the examiner judged as passing.
  Next version: the examiner's traffic light drives the verdict; the listen-for
  list only reports coverage.
- **Practice felt easier than the real exam.** Add harder follow-ups that ask
  the examinand to *compare* and *apply*, not only define.
- The `Läs på` output (what to restudy, by source) is the most useful artifact.
  It is retrieval feedback, so protect it.

## Proposed shape for the new project

**Separate content from engine.** The prototype's biggest limit is that course
content is code. Make a **course pack** a data file and the app generic:

```
course-pack/
  pack.json        # course name, code, exam format (minutes, phases), language
  criteria.json    # G/VG rows, each with a code (G2, VG3) and wording
  questions.json   # id, part, text, followups[], listenFor[{text, source}], tags
  terms.json       # term, category, definition, scenario, source, verified flag
```

- Pack authoring = writing JSON/YAML by hand or generating it from course
  documents with an LLM. Provide a JSON Schema and a validator so classmates'
  packs fail loudly.
- App = static site (GitHub Pages), no backend required for the base mode.
  Packs load from the repo or from a local file the user drags in, which lets
  people keep private material private.

**Suggested phases**

1. Port v3 to engine + pack format, with the 972G03 pack as the first pack.
   Fix the verdict logic (examiner light drives it).
2. Voice recording of the examinand's answer (MediaRecorder), stored locally.
3. Transcription: on-device first (Whisper via `faster-whisper`/whisper.cpp, or
   in-browser via WASM/WebGPU where hardware allows), with an optional
   OpenAI-compatible endpoint as a pluggable provider.
4. LLM analysis of the transcript against the pack: which terms and sources
   were used, which *Lyssna efter* points were covered, which criteria were
   evidenced, and a *Läs på* list. Output stays structured (JSON) so the UI
   renders it and the examiner can override it.
5. Question generation from a pack's material, with human review before a
   question enters a pack.

**Provider abstraction.** One interface for transcription and one for chat/LLM,
each with implementations: local (Ollama / whisper.cpp), OpenAI-compatible
endpoint (any base URL + key). User chooses in settings. Keys stay in the
browser and are never committed. Degrade gracefully: with no model configured,
the tool is still the timer + checklist app it is today.

**Hardware.** Classmates' machines vary. Offer tiers: no model (checklists
only), small local model, remote endpoint. Do not assume a GPU.

## Constraints that must carry over

- **Public repo.** Only the group's own questions, page numbers and term
  definitions go in. The course's own material (slides, transcripts, PDFs,
  lecture recordings, LiU's kursdokument) must never be committed. Say so in
  the README and add a `.gitignore` for a local `private/` folder.
- **Other people's voices.** Recordings of a classmate are personal data. Keep
  audio on-device by default, make cloud transcription an explicit opt-in per
  session, and tell the examinand before recording. (The vault's rule for
  lecture recordings is the same: local Whisper so voices never leave the machine.)
- **No synthesis by the LLM for the learner.** The LLM may analyse an answer
  and name gaps; it must not write the model answer. A gap is reported as
  "missing: source for X", never as the missing paragraph. This matches the
  vault's examiner rule and is what makes the practice work.
- **Provenance.** Anything Claude wrote from general knowledge, not from the
  course material, is marked `⚠` until a human has checked it against the
  source. Scenarios are marked as the author's own examples. Keep both as
  fields in `terms.json` and `questions.json`.
- **Language.** Course content in Swedish; UI strings in one file so other
  languages are possible. No Oxford comma in Swedish text.
- **Generic naming.** The prototype says "munta", MTN1, Lgr22. Those belong in
  the pack, not the engine.

## Open decisions for the new session

- Framework: stay vanilla/ES modules, or Svelte/Vue/React + Vite? A build step
  is fine on GitHub Pages; zero-dependency is nicer for classmates who fork.
- Browser-only (WebGPU Whisper, WebLLM) vs. a small local companion server.
  Browser-only is easier to share; a companion is more capable.
- Where classmates' packs live: PRs to the repo, or private files loaded locally.
- Whether the examiner and examinand use one device or two (a shared session
  would need sync, so start with one).
