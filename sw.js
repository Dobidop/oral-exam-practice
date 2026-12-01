// Service worker, for two jobs:
//
// 1. Cross-origin isolation on hosts that cannot set headers (GitHub Pages).
//    The speech model only uses several CPU threads when the page is "cross-
//    origin isolated", which needs the COOP and COEP headers. We add them to
//    every same-origin response here. Cross-origin requests (the CDN, Hugging
//    Face, LLM APIs) are left alone: they all use CORS, which COEP accepts.
//
// 2. Offline use. Same-origin files are fetched from the network first, so an
//    update is seen at once, and a cached copy is used only when offline.

const CACHE = "oralexam-app-v1";

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));

function isolate(res) {
  if (!res || res.status === 0 || res.type === "opaque") return res;
  const headers = new Headers(res.headers);
  headers.set("Cross-Origin-Opener-Policy", "same-origin");
  headers.set("Cross-Origin-Embedder-Policy", "require-corp");
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
}

self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  // Never keep private material, even if a server happened to serve it
  if (url.pathname.includes("/private/")) return;
  e.respondWith((async () => {
    try {
      const res = await fetch(req, { cache: "no-cache" });
      if (res.ok) {
        const copy = res.clone();
        caches.open(CACHE).then((c) => c.put(req, copy)).catch(() => {});
      }
      return isolate(res);
    } catch (err) {
      const cached = await caches.match(req);
      if (cached) return isolate(cached);
      throw err;
    }
  })());
});
