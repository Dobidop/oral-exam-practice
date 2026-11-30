// localStorage wrapper. Everything is namespaced per pack, so two courses
// never share a session or history. Nothing here leaves the browser.

const NS = "oralexam.v1";
const key = (...parts) => [NS, ...parts].join(".");

function get(k, fallback) {
  try { const v = localStorage.getItem(k); return v === null ? fallback : JSON.parse(v); }
  catch { return fallback; }
}
/** Returns false when storage is full or blocked, so the UI can say so. */
function set(k, v) {
  try { localStorage.setItem(k, JSON.stringify(v)); return true; }
  catch { return false; }
}

export const store = {
  // The session in progress: { record, qi, clock }
  loadSession: (packId) => get(key(packId, "session"), null),
  saveSession: (packId, s) => set(key(packId, "session"), s),
  clearSession: (packId) => localStorage.removeItem(key(packId, "session")),

  // Finished rounds, as structured records (see summary.js)
  loadHistory: (packId) => get(key(packId, "history"), []),
  saveHistory: (packId, h) => set(key(packId, "history"), h),

  // Names last typed on this device, and small settings
  loadPrefs: () => get(key("prefs"), { examinee: "", examiner: "", beep: true }),
  savePrefs: (p) => set(key("prefs"), p),

  // Which pack was open last: { kind: "bundled", path } or { kind: "local", id }
  loadLastPack: () => get(key("lastPack"), null),
  saveLastPack: (ref) => set(key("lastPack"), ref),

  // Packs the user opened from a file are kept here, so a reload keeps them.
  loadLocalPacks: () => get(key("localPacks"), {}),
  saveLocalPack: (pack) => { const all = store.loadLocalPacks(); all[pack.id] = pack; return set(key("localPacks"), all); },
  removeLocalPack: (id) => { const all = store.loadLocalPacks(); delete all[id]; return set(key("localPacks"), all); },
};

/** Merge imported records into a history list, by record id. */
export function mergeHistory(current, incoming, packId) {
  const out = [...current];
  let added = 0;
  for (const r of incoming) {
    if (!r || typeof r !== "object" || r.packId !== packId || !r.id || !r.answers) continue;
    const at = out.findIndex((x) => x.id === r.id);
    if (at >= 0) out[at] = r; else { out.push(r); added++; }
  }
  out.sort((a, b) => String(a.finishedAt ?? a.startedAt).localeCompare(String(b.finishedAt ?? b.startedAt)));
  return { history: out, added };
}
