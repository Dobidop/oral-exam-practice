// Recorded answers in IndexedDB (localStorage is far too small for audio).
// Recordings are personal data: they never leave this device unless the user
// downloads one, and deleting a round deletes its recordings.
//
// A clip is one continuous recording of one question in one round:
//   { id, packId, recordId, questionId, seq, mimeType, durationMs, createdAt,
//     marks: [{ phase, atMs }], blob }
// `marks` say where each clock phase starts inside the clip (in recorded time,
// pauses excluded), so a later transcription step can tell the answer from the
// follow-up.

const DB = "oralexam-audio", VERSION = 1, STORE = "clips";

let dbPromise = null;
function db() {
  dbPromise ??= new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, VERSION);
    req.onupgradeneeded = () => {
      const s = req.result.createObjectStore(STORE, { keyPath: "id" });
      s.createIndex("byRecord", "recordId");
      s.createIndex("byPack", "packId");
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

const done = (req) => new Promise((resolve, reject) => { req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error); });

async function tx(mode, fn) {
  const d = await db();
  const t = d.transaction(STORE, mode);
  const result = await fn(t.objectStore(STORE));
  await new Promise((resolve, reject) => { t.oncomplete = resolve; t.onerror = () => reject(t.error); t.onabort = () => reject(t.error); });
  return result;
}

export const audioStore = {
  available: () => typeof indexedDB !== "undefined",

  put: (clip) => tx("readwrite", (s) => done(s.put(clip))),

  get: (id) => tx("readonly", (s) => done(s.get(id))),

  /** Merge fields into a stored clip (used for transcripts). Returns the updated clip. */
  update: (id, patch) => tx("readwrite", async (s) => {
    const clip = await done(s.get(id));
    if (!clip) return null;
    Object.assign(clip, patch);
    await done(s.put(clip));
    return clip;
  }),

  /** All clips of a round, ordered by question then sequence. */
  forRecord: (recordId) => tx("readonly", async (s) => {
    const clips = await done(s.index("byRecord").getAll(recordId));
    return clips.sort((a, b) => a.questionId.localeCompare(b.questionId) || a.seq - b.seq);
  }),

  /** Clip counts and sizes for a pack, without loading audio into the page. */
  usage: (packId) => tx("readonly", async (s) => {
    const clips = await done(s.index("byPack").getAll(packId));
    return { count: clips.length, bytes: clips.reduce((n, c) => n + (c.blob?.size ?? 0), 0), recordIds: new Set(clips.map((c) => c.recordId)) };
  }),

  deleteRecord: (recordId) => tx("readwrite", async (s) => {
    const keys = await done(s.index("byRecord").getAllKeys(recordId));
    keys.forEach((k) => s.delete(k));
    return keys.length;
  }),

  deletePack: (packId) => tx("readwrite", async (s) => {
    const keys = await done(s.index("byPack").getAllKeys(packId));
    keys.forEach((k) => s.delete(k));
    return keys.length;
  }),

  deleteClip: (id) => tx("readwrite", (s) => done(s.delete(id))),
};
