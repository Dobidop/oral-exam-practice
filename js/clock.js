// Phase clock that reads wall time instead of counting ticks, so a throttled
// background tab or a locked phone does not make it drift.
//
// State is a plain object so it can be saved with the session:
//   { phase, phaseMs, totalMs, since, overtimeFired, totalFired }
// `since` is the epoch ms when the clock last started, or null when paused.
// Earlier phases roll over into the next one when they run out; the last phase
// runs into overtime (negative time left).

export function newClock() {
  return { phase: 0, phaseMs: 0, totalMs: 0, since: null, overtimeFired: false, totalFired: false };
}

export const isRunning = (c) => c.since !== null;

function elapsed(c, now) {
  const run = c.since === null ? 0 : Math.max(0, now - c.since);
  return { phaseMs: c.phaseMs + run, totalMs: c.totalMs + run };
}

/** Fold running time into the stored counters. */
function settle(c, now) {
  if (c.since === null) return;
  const e = elapsed(c, now);
  c.phaseMs = e.phaseMs; c.totalMs = e.totalMs; c.since = now;
}

export function start(c, now) { if (c.since === null) c.since = now; }
export function pause(c, now) { settle(c, now); c.since = null; }

/** Jump to a phase and reset its time. Keeps running state and total time. */
export function goToPhase(c, i, now) {
  settle(c, now);
  c.phase = i; c.phaseMs = 0; c.overtimeFired = false;
}

/** Next question: pause and start over at the first phase. Total time carries on. */
export function resetForQuestion(c, now) {
  pause(c, now);
  c.phase = 0; c.phaseMs = 0; c.overtimeFired = false;
}

/** Seconds left, rounded up while positive, so 0:00 shows only when time is out. */
const secLeft = (ms) => Math.ceil(ms / 1000) || 0;

export function read(c, phases, totalSec, now) {
  const e = elapsed(c, now);
  const dur = phases[c.phase].seconds * 1000;
  return {
    phase: c.phase,
    phaseLeft: secLeft(dur - e.phaseMs),
    phaseFraction: Math.min(1, e.phaseMs / dur),
    totalLeft: secLeft(totalSec * 1000 - e.totalMs),
    running: c.since !== null,
  };
}

/**
 * Advance phases that have run out and report what happened since last tick:
 * "phaseEnd" (rolled into the next phase), "overtime" (last phase ran out),
 * "totalEnd" (the whole round's time ran out). Mutates `c`.
 */
export function tick(c, phases, totalSec, now) {
  const events = [];
  if (c.since === null) return events;
  settle(c, now);
  while (c.phase < phases.length - 1 && c.phaseMs >= phases[c.phase].seconds * 1000) {
    c.phaseMs -= phases[c.phase].seconds * 1000;
    c.phase++;
    events.push("phaseEnd");
  }
  if (c.phase === phases.length - 1 && !c.overtimeFired && c.phaseMs >= phases[c.phase].seconds * 1000) {
    c.overtimeFired = true; events.push("overtime");
  }
  if (!c.totalFired && c.totalMs >= totalSec * 1000) { c.totalFired = true; events.push("totalEnd"); }
  return events;
}

export function fmt(sec) {
  const n = Math.abs(sec);
  return (sec < 0 ? "−" : "") + Math.floor(n / 60) + ":" + String(n % 60).padStart(2, "0");
}

/**
 * Parse a duration typed by a person: "2:30" (minutes:seconds), or a plain
 * number of minutes ("3", "2,5", "2.5"). Returns whole seconds, or null.
 */
export function parseDuration(text) {
  const t = String(text ?? "").trim().replace(",", ".");
  let sec = null;
  const m = t.match(/^(\d{1,3}):([0-5]?\d)$/);
  if (m) sec = Number(m[1]) * 60 + Number(m[2]);
  else if (/^\d+(\.\d+)?$/.test(t)) sec = Math.round(Number(t) * 60);
  return sec !== null && sec > 0 ? sec : null;
}
