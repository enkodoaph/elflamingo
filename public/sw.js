/* RF-34: service worker (script clásico, sin módulos).
 * BUILD lo sustituye el workflow de Pages por los 7 primeros caracteres del
 * SHA del despliegue; las cachés viejas se borran al activarse. ver ADR 0017. */
const BUILD = "__BUILD__";
const CACHE_NAME = "elflamingo-" + BUILD;

importScripts("sw-rules.js");

self.addEventListener("install", (event) => {
  event.waitUntil((async () => {
    try {
      const res = await fetch(new URL("precache.json", self.registration.scope));
      if (!res.ok) return;
      const files = await res.json();
      if (!Array.isArray(files) || !files.length) return;
      const cache = await caches.open(CACHE_NAME);
      await cache.addAll(files.map((f) => new URL(f, self.registration.scope).href));
    } catch (e) {
      // En local precache.json no existe: se sigue solo con stale-while-revalidate.
    }
  })());
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(
      keys
        .filter((key) => key.startsWith("elflamingo-") && key !== CACHE_NAME)
        .map((key) => caches.delete(key))
    );
    try { await self.clients.claim(); } catch (e) {}
  })());
});

self.addEventListener("message", (event) => {
  if (event.data && event.data.type === "SKIP_WAITING") {
    self.skipWaiting();
  }
});

async function cacheFirst(request) {
  const cache = await caches.open(CACHE_NAME);
  const cached = await cache.match(request);
  if (cached) return cached;
  const res = await fetch(request);
  if (res && (res.ok || res.type === "opaque")) {
    try { await cache.put(request, res.clone()); } catch (e) {}
  }
  return res;
}

async function staleWhileRevalidate(event) {
  const request = event.request;
  const cache = await caches.open(CACHE_NAME);
  const cached = await cache.match(request);
  const update = fetch(request).then(async (res) => {
    if (res && (res.ok || res.type === "opaque")) {
      try { await cache.put(request, res.clone()); } catch (e) {}
    }
    return res;
  }).catch(() => null);
  if (cached) {
    event.waitUntil(update);
    return cached;
  }
  const res = await update;
  if (res) return res;
  if (request.mode === "navigate") {
    const fallback = await cache.match(new URL("index.html", self.registration.scope).href)
      || await cache.match("index.html");
    if (fallback) return fallback;
  }
  return Response.error();
}

self.addEventListener("fetch", (event) => {
  const request = event.request;
  const rules = globalThis.SwRules;
  if (!rules) return;
  if (!rules.shouldHandle(request.url, request.method, request.headers, self.location.origin)) return;
  const strategy = rules.classify(request.url, request.method, request.headers, self.location.origin);
  if (strategy === "cache-first") {
    event.respondWith(cacheFirst(request).catch(() => Response.error()));
  } else if (strategy === "stale-while-revalidate") {
    event.respondWith(staleWhileRevalidate(event));
  }
});
