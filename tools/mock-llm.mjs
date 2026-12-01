#!/usr/bin/env node
// A fake OpenAI-compatible endpoint for testing the AI analysis without a real
// model or API key: `node tools/mock-llm.mjs [port]`, then use the base URL
// http://localhost:8787/v1 in the app. It rates a listen-for point "ja" when
// most of its longer words occur in the transcript, and quotes them.
// GET /last returns the last request body, for tests.

import { createServer } from "node:http";

const port = Number(process.argv[2] || 8787);
let last = null;

const cors = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "authorization, content-type",
  "access-control-allow-methods": "GET, POST, OPTIONS",
};
const send = (res, status, obj) => { res.writeHead(status, { "content-type": "application/json", ...cors }); res.end(JSON.stringify(obj)); };

const words = (s) => (s.toLowerCase().match(/[\p{L}]{6,}/gu) ?? []);

function analyse(body) {
  const user = body.messages.find((m) => m.role === "user")?.content ?? "";
  const transcript = (user.match(/<transcript>\n([\s\S]*?)\n<\/transcript>/)?.[1] ?? "").replace(/^\[[^\]]*\]\s*/gm, "");
  const t = transcript.toLowerCase();
  const items = [...user.matchAll(/^- id (\S+): (.*)$/gm)].map((m) => ({ id: m[1], text: m[2] }));
  const schema = body.response_format?.json_schema?.schema;
  const enumOf = (k) => schema?.properties?.[k]?.items?.properties?.id?.enum ?? [];
  const rate = (it) => {
    const w = words(it.text.replace(/\(source:.*$/, ""));
    const hit = w.filter((x) => t.includes(x));
    const share = w.length ? hit.length / w.length : 0;
    const rating = share >= 0.5 ? "ja" : share > 0 ? "delvis" : "nej";
    const i = hit.length ? t.indexOf(hit[0]) : -1;
    const evidence = rating === "nej" || i < 0 ? "" : transcript.slice(i, i + 60).split(/\s+/).slice(0, 6).join(" ");
    return { id: it.id, rating, evidence };
  };
  const listenIds = new Set(enumOf("listenFor")), critIds = new Set(enumOf("criteria"));
  const listenFor = items.filter((i) => listenIds.has(i.id)).map(rate);
  const yes = listenFor.filter((x) => x.rating === "ja").length;
  return {
    summary: `Testsvar från mock-servern: ${yes} av ${listenFor.length} punkter hördes.`,
    light: yes >= listenFor.length / 2 ? "g" : yes ? "y" : "r",
    listenFor,
    criteria: items.filter((i) => critIds.has(i.id)).map((it) => ({ id: it.id, rating: "nej", evidence: "" })),
    terms: [],
    gaps: listenFor.filter((x) => x.rating !== "ja").slice(0, 3).map((x) => ({ listenId: x.id, text: "Punkten hördes inte tydligt" })),
    errors: [],
    probe: "Kan du ge ett konkret exempel från en klass och förklara varför det spelar roll för eleven?",
  };
}

let probes = 0;
/** Live follow-up: every other check suggests a numbered question. */
function probe(body) {
  probes++;
  if (probes % 2 === 0) return { ask: false, question: "", why: "", listenId: "" };
  return { ask: true, question: `Kan du ge ett exempel på det du just sa (testfråga ${probes})?`, why: "påstående utan exempel", listenId: "" };
}

createServer((req, res) => {
  if (req.method === "OPTIONS") { res.writeHead(204, cors); res.end(); return; }
  const path = new URL(req.url, "http://x").pathname;
  if (req.method === "GET" && path === "/v1/models") return send(res, 200, { object: "list", data: [{ id: "mock-analyst" }] });
  if (req.method === "GET" && path === "/last") return send(res, 200, last ?? {});
  if (req.method === "POST" && path === "/v1/chat/completions") {
    let raw = "";
    req.on("data", (c) => { raw += c; });
    req.on("end", () => {
      const body = JSON.parse(raw || "{}");
      last = { headers: req.headers, body };
      const isPing = (body.messages ?? []).some((m) => String(m.content).includes('{"ok": true}'));
      const isProbe = !!body.response_format?.json_schema?.schema?.properties?.ask;
      const content = JSON.stringify(isPing ? { ok: true } : isProbe ? probe(body) : analyse(body));
      send(res, 200, { id: "mock", object: "chat.completion", model: body.model, choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }], usage: {} });
    });
    return;
  }
  send(res, 404, { error: { message: `No route ${req.method} ${path}` } });
}).listen(port, "127.0.0.1", () => console.log(`Mock LLM on http://localhost:${port}/v1`));
