/* KengDown PWA Service Worker — Offline App Shell Cache (never caches /api/ streams) */
const CACHE_NAME = "kengdown-shell-v1";
const SHELL_ASSETS = [
  "./",
  "./index.html",
  "./manifest.json",
  "./assets/css/tokens.css",
  "./assets/css/base.css",
  "./assets/css/app.css",
  "./assets/js/app.js",
  "./assets/js/api.js",
  "./assets/js/detector.js",
  "./assets/js/direct-resolver.js",
  "./assets/js/queue.js",
  "./assets/js/storage.js",
  "./assets/icons/icon.svg",
  "./assets/icons/icon-192.png",
  "./assets/icons/icon-512.png",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(SHELL_ASSETS)).then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;

  const url = new URL(request.url);
  // Never intercept backend API requests, SSE event streams, or external file downloads
  if (url.pathname.includes("/api/") || url.origin !== self.location.origin) {
    return;
  }

  // Network-first for HTML/CSS/JS so updates roll out immediately; fall back to offline cache
  event.respondWith(
    fetch(request)
      .then((response) => {
        if (response.ok) {
          const clone = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(request, clone));
        }
        return response;
      })
      .catch(() => caches.match(request).then((hit) => hit || caches.match("./index.html")))
  );
});
