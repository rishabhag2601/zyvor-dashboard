// Minimal service worker — installability + an offline fallback shell.
// The dashboard is data-heavy and behind per-user auth, so this intentionally
// does NOT cache API responses or page HTML (stale/cross-account data risk
// on a shared browser profile). It only precaches static, non-personalized
// assets and serves a static offline page when navigation fails.
const CACHE_NAME = "towish-shell-v1";
const PRECACHE_URLS = [
  "/offline.html",
  "/manifest.json",
  "/icons/icon-192.png",
  "/icons/icon-512.png",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(PRECACHE_URLS)).then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.mode !== "navigate") return; // let everything else (API, assets) hit the network as usual

  event.respondWith(
    fetch(request).catch(() => caches.match("/offline.html"))
  );
});
