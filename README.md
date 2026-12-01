# Oral exam practice

A practice tool for oral exams. Two students take turns as examiner and
examinee: timed rounds, a question card with follow-ups, a checklist of what to
listen for, the course's grading criteria, a traffic light per question, and a
summary with a study list grouped by source.

The app is generic. Everything course-specific is in a **course pack** (JSON
files). The first pack is 972G03 Kunskapsbedömning (MTN1), converted from the
v3 prototype. See [docs/HANDOFF.md](docs/HANDOFF.md) for the background and the
roadmap.

## Hosting on GitHub Pages

The app is plain static files with relative paths, so GitHub Pages can serve
the repo as is:

1. Push the repo to GitHub.
2. Under *Settings → Pages*, deploy from the `main` branch, root folder.

Anyone with the link can then use it. Everything personal stays in each
visitor's own browser: rounds, recordings, API keys and packs they open.

- **Multithreading:** Pages cannot send the COOP/COEP headers that
  multithreaded CPU transcription needs. [sw.js](sw.js), a small service
  worker, adds them to the app's own files, and the page reloads once on the
  first visit so they apply. Without a service worker (very old browsers)
  everything still works, single-threaded.
- **Offline:** the service worker also caches the app, network first, so
  updates are seen at once. Speech models are cached by the browser after
  their first download.
- **What becomes public:** everything committed. `private/`, `excerpts*.json`
  and exported history are git-ignored; check `git status` before pushing.
- `.nojekyll` stops GitHub from running Jekyll on the files.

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

## Practising alone

Tick *Jag övar ensam* on the start page, and the app takes the examiner's
role:

- It reads the question aloud before the clock starts.
- It speaks live follow-up suggestions as they come, like an examiner who
  interrupts.
- It reads a follow-up question when the follow-up phase starts: the newest
  unasked AI suggestion, or else the pack's own.
- When you move on, the AI rates the finished question in the background and
  sets its traffic light, marked "satt av AI".

Everything the app says during a recording is marked as the examiner's, so
its voice coming back through the microphone never counts as your answer.
No consent prompt is shown, since it is your own voice. Reading aloud needs a
system voice for the pack's language; without one, the rest still works.

## Building a round

On the start page, a round can be:

- **Färdiga set:** the pack's own sets.
- **Slumpa ur frågebanken:** N questions drawn from the chosen categories,
  optionally spread across them and weighted by history:
  - red or *pass* last time ×4, yellow ×2.5, never asked ×1.5, green ×0.6
  - the last round's questions ×0.25, the round before ×0.5
  - with an examinee name, their own history is used, so each person
    practises their own weak spots
  - a single question can be swapped out
- **Välj frågor:** pick questions from the bank by hand, with search and a
  category filter.

## Statistics

*Statistik* in the header shows, for everyone or one examinee:

- traffic lights in total, round by round, and per category
- how often each criterion was heard
- the sources that come up most on the study lists
- every question's recent results

*Öva på det som inte satt* starts a weighted draw for that person. Chart
colours are kept separate from the UI's status colours and are validated for
colour-vision deficiency in both themes.

## Timing

The pack sets the phases (for 972G03: answer 2:30, follow-up 1:00) and the
minutes per examinee. Under *Tider* on the start page, each phase and the
total can be changed for that pack on this device. A time can be typed as
`2:30` or as minutes (`2,5`). Each round stores the timing it used.
*Återställ kursens tider* goes back to the pack's own.

## Editing packs

*Redigera paket* in the header opens the current pack in the editor, and
*Skapa nytt kurspaket* on the pack page starts from an empty one. The editor
covers basic info and language, exam phases and levels, criteria, categories,
questions (with listen-for points, sources, excerpts and terms), the term bank
and sets.

- Validation runs as you type; saving is blocked while there are errors.
- The draft is saved as you go and can be resumed.
- *Spara i webbläsaren* stores the pack locally and opens it. It keeps the
  same id, so its history follows.
- *Ladda ner som en fil* gives one self-contained pack file, which can be
  opened from file on any device. Excerpts are left out.
- *Ladda ner repo-filer* gives `pack.json`, `criteria.json`,
  `questions.json` and `terms.json` for `packs/<course>/`, plus
  `excerpts.json` when there are excerpts; that one is git-ignored.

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

## Recording answers

Tick *Spela in examinandens svar* before starting a round. The app then asks
the examiner to check with the examinee first, and opens the microphone only
after that. The consent is saved with the round.

- Recording follows the clock: it starts, pauses and resumes with it, and each
  question gets its own clip. Phase changes are marked inside the clip, so a
  later transcription step can tell the answer from the follow-up.
- Clips are kept in the browser's IndexedDB (Opus in WebM, or AAC in MP4 on
  Safari, at 32 kbit/s: about 4 MB per 15 minutes). They never leave the device
  unless someone downloads one. Exported history does not include audio.
- Recording can be stopped mid-round. Clips can be deleted one at a time, per
  round, or all at once, and clearing the history deletes its audio.
- The microphone is released as soon as the round leaves the question view.
- Known limit: a clip still being recorded is lost if the page is reloaded or
  closed. Clips are saved when the examiner moves to another question, ends the
  recording to listen, or finishes the round.

## Transcription

Recordings can be transcribed in the browser with Whisper, run by
[transformers.js](https://huggingface.co/docs/transformers.js) in a Web Worker.
Audio never leaves the device: the worker only receives decoded samples.

- **Models** ([js/config.js](js/config.js)): for Swedish packs the default is
  [KB-Whisper](https://huggingface.co/KBLab/kb-whisper-base) from the National
  Library of Sweden, in the browser-ready versions from `onnx-community`. Tiny,
  base and small are offered, plus multilingual Whisper base for other
  languages.
- **Downloads:** the library comes from jsDelivr and the model from Hugging Face
  the first time, then both are cached by the browser. KB-Whisper base is about
  110 MB with WebGPU and 16-bit float support, 206 MB with WebGPU without it,
  and 182 MB on the CPU. These are the only outside requests the app makes;
  point `TRANSFORMERS_URL` at your own copy to avoid the CDN.
- **Hardware:** WebGPU when available, otherwise WebAssembly on the CPU, with
  an automatic fallback if WebGPU fails. In tests, 31 seconds of Swedish speech
  took about 6 s on WebGPU and 12 s on the CPU (18 s without the isolation
  headers below).
- **When:** while the examinee speaks (the default), when the question is
  done, or only on click.
- **Live mode** ([js/segmenter.js](js/segmenter.js),
  [js/live-tap.js](js/live-tap.js)). An AudioWorklet taps the microphone next
  to the recorder, and the audio is cut into pieces at pauses:
  - A piece ends at 0.6 s of silence once it is at least 2.5 s long, and always
    by 25 s, at the quietest recent moment.
  - Each piece is transcribed while the examinee keeps talking, so the
    transcript is ready when the question ends.
  - Silence never reaches Whisper, which removes most invented text.
  - The model loads when the round starts, and the clock bar shows whether
    transcription keeps up.
  - *Transkribera igen* still runs over the whole recording, which can be
    slightly more accurate at piece boundaries.
- **Speed:** every transcript states its speed, for example
  "18 s för 25 s tal (0,7 × realtid)". Below 1 × real time, live mode keeps up.
- **Phases and speakers:** each transcript is split into answer and follow-up
  using the phase marks in the recording.
- **Speaker button:** the examiner holds *Examinatorn talar* while speaking, or
  clicks it on and off. That part of the recording is marked as the examiner's
  and cut into its own piece. The transcript, the export and the AI prompt
  label it, and the AI never credits the examiner's words to the examinee.
- **Corrections:** the examiner can correct a transcript. The model's text is
  kept and can be restored.
- **Export:** the summary's text export can include transcripts. This is off by
  default, because the transcript is the examinee's own words.
- Known Whisper habits are filtered: phantom subtitle credits on silence
  ("Textning.nu", "Tack för att ni tittade") and the same sentence looping.

`tools/serve.mjs` sends `Cross-Origin-Opener-Policy` and
`Cross-Origin-Embedder-Policy` headers, which let the CPU path use several
threads. Servers without them (`python -m http.server`, GitHub Pages) still
work, single-threaded.

## AI analysis

A language model can read each transcript and suggest ratings, with quotes
from the transcript as evidence. Set it up under *AI-analys* on the start page.

**Endpoints** ([js/llm.js](js/llm.js)). Two wire formats cover nearly every
service:

| Format | Path | Works with |
| --- | --- | --- |
| OpenAI-compatible | `{base}/chat/completions` | OpenAI, OpenRouter, Groq, Mistral, LM Studio, Ollama (`/v1`), vLLM, LiteLLM, llama.cpp server … |
| Anthropic | `{base}/v1/messages` | Claude (Messages API, structured JSON output) |

Presets fill in the address. *Annan OpenAI-kompatibel adress* takes any base
URL. For OpenAI-compatible servers the app first asks for a strict JSON schema,
then falls back to JSON mode and then to plain text, and remembers what worked
for each endpoint and model. It also switches between `max_tokens` and
`max_completion_tokens` as the server requires.

**What the model may do** ([js/analysis.js](js/analysis.js)):

- It rates each listen-for point and criterion Ja, Delvis or Nej, quoting the
  examinee's words. Quotes that are not found in the transcript are flagged ⚠.
- It names gaps in a few words. Gap text is capped at 140 characters, so it
  cannot write the model answer.
- It suggests one probing follow-up question and a traffic light.
- The transcript goes inside a `<transcript>` block, and the prompt tells the
  model that its content is data, not instructions.

**The examiner decides.** Suggestions change nothing until the examiner
chooses *Använd förslagen*, which fills only ratings the examiner left empty.
The examiner's own ratings and traffic light are never overwritten.

**Privacy:**

- For a non-local address, the app asks once per round for the examinee's
  consent before sending, and stores that consent with the round.
- Names are never sent.
- The API key stays in `sessionStorage`, or in `localStorage` only if the user
  ticks *Kom ihåg*. It is sent only to the configured address and never
  exported.
- Local servers (LM Studio, Ollama) keep everything on the machine.

**CORS.** The browser calls the endpoint directly, so the server must allow
it:

- LM Studio: enable CORS (`lms server start --cors`).
- Ollama: set `OLLAMA_ORIGINS`.
- Anthropic: the app sends `anthropic-dangerous-direct-browser-access: true`.

**In the question view.** *Bedöm med AI* sits next to the traffic light:

1. It ends the recording.
2. It waits for the transcript.
3. It analyses the answer and fills in the listen-for points, criteria and
   terms the examiner left empty.

The examiner's own ratings stay, and the suggested light is offered with a
button rather than set. The summary's AI section shows the same result.

**Live follow-ups** (opt-in: *Föreslå följdfrågor medan examinanden svarar*).
In live transcription mode, the app checks after each transcribed piece
whether a follow-up is due:

- A check needs at least 20 s of speech, 25 s since the last check, and the
  examinee to be the one speaking.
- There are at most 3 checks per question; *Föreslå nu* asks at once.
- Each check sends the transcript so far and the suggestions already made.
- The model is told that most pauses need no question, and to ask only about
  a gap, an unsourced claim or a term used as a label, without hinting at the
  answer.
- Suggestions appear in the question view with what prompted them, and can be
  marked as asked. They are saved with the round.
- A soft two-note chime announces a new suggestion. It can be switched off in
  the panel.
- *Läs upp* reads a suggestion with the browser's speech synthesis, which is
  useful when practising alone. It uses a voice for the pack's language, and
  is disabled with instructions when none is installed: browsers otherwise
  fall back to an English voice. Chrome on Windows uses the system voices;
  Edge ships Swedish voices of its own.
- For a cloud endpoint, the recording consent mentions that transcripts go to
  that host during the answer.

Each check costs about as much as one analysis: roughly 1 US cent on Claude
Sonnet, so at most about 3 cents per question.

**Source excerpts.** A listen-for point can carry a short passage from its
source (about a page), so the model can check claims against the book instead
of only against the point's summary. The passage is sent only with that
question, capped at 1,800 characters per point and 6,000 per question.

- Put excerpts in an optional `excerpts.json` next to the pack, as
  listen-for id → text ([schema](schema/excerpts.schema.json)), and add
  `"excerpts": "excerpts.json"` under `files` in `pack.json`.
- `packs/*/excerpts*.json` is git-ignored, so book text stays on your machine.
  A missing file is not an error.
- An `excerpt` field directly on a listen-for point also works, for example
  when an LLM generates the questions together with their sources.

**Testing without a model.** `node tools/mock-llm.mjs` starts a fake
OpenAI-compatible endpoint on `http://localhost:8787/v1`.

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
| `js/recorder.js` | Microphone recording that follows the clock, with phase marks |
| `js/audio-store.js` | Recorded clips in IndexedDB |
| `js/transcriber.js` | Decodes clips to 16 kHz and queues them for the worker |
| `js/transcribe-worker.js` | Runs Whisper (transformers.js) off the main thread |
| `js/transcript.js` | Cleanup, phase and speaker splitting of transcripts (pure) |
| `js/segmenter.js` | Cuts live audio into speech pieces at pauses (pure) |
| `js/live-tap.js`, `js/pcm-worklet.js` | Microphone tap for live transcription |
| `js/config.js` | Model list, CDN URL and Whisper options |
| `js/llm.js` | LLM providers (OpenAI-compatible, Anthropic) over plain fetch |
| `js/analysis.js` | Prompt, schema and validation for answer analysis (pure) |
| `js/ai-ui.js` | AI settings and the analysis section of the summary |
| `tools/mock-llm.mjs` | Fake OpenAI-compatible endpoint for tests |
| `js/draw.js` | Weighted question draws from history (pure) |
| `js/stats.js` | Statistics over rounds, per examinee (pure) |
| `js/editor.js`, `js/editor-model.js` | Pack editor (UI, and its pure data side) |
| `sw.js` | Service worker: isolation headers and offline cache |
| `js/strings.sv.js` | Every UI string. Copy it to add a language |
| `tools/import-prototype.mjs` | One-off converter from the v3 prototype HTML |

## Roadmap

Possible next steps, not yet planned:

- **From sources to excerpts:** turn course PDFs (page-numbered text from
  the vault's `pdftext.py` / `ocr.py`) into `excerpts.json` entries for the
  pages each listen-for point cites.
- **Question generation:** an LLM drafts new questions, with listen-for
  points, sources and excerpts, from course material. Each draft stays
  marked ⚠ until a person has reviewed it.
