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

  // Timing overrides per pack: { phases: { [phaseId]: seconds }, minutes }
  loadTiming: (packId) => get(key(packId, "timing"), null),
  saveTiming: (packId, t) => (t ? set(key(packId, "timing"), t) : (localStorage.removeItem(key(packId, "timing")), true)),

  // Names last typed on this device, and small settings
  loadPrefs: () => get(key("prefs"), { examinee: "", examiner: "", beep: true }),
  savePrefs: (p) => set(key("prefs"), p),

  // Which pack was open last: { kind: "bundled", path } or { kind: "local", id }
  loadLastPack: () => get(key("lastPack"), null),
  saveLastPack: (ref) => set(key("lastPack"), ref),

  // LLM endpoint settings (no key): { preset, provider, baseUrl, model }
  loadAi: () => get(key("ai"), null),
  saveAi: (cfg) => set(key("ai"), cfg),

  // The API key lives in sessionStorage (gone when the browser closes) unless
  // the user asks to remember it on this device. Never exported, never in history.
  loadAiKey: () => {
    try { return sessionStorage.getItem(key("aiKey")) ?? localStorage.getItem(key("aiKey")) ?? ""; } catch { return ""; }
  },
  aiKeyRemembered: () => { try { return localStorage.getItem(key("aiKey")) !== null; } catch { return false; } },
  saveAiKey: (k, remember) => {
    try {
      localStorage.removeItem(key("aiKey")); sessionStorage.removeItem(key("aiKey"));
      if (k) (remember ? localStorage : sessionStorage).setItem(key("aiKey"), k);
      return true;
    } catch { return false; }
  },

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
