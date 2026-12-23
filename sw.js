// v15 — 2026-12-24. The app loads nothing from other sites, so only its own files are cached.
// CacheStorage is shared by every app on an origin, including GitHub Pages.
const CACHE_PREFIX = `solar-forecast:${self.registration.scope}:`;
const CACHE_NAME = `${CACHE_PREFIX}v15`;
const SHELL_ASSETS = [
  './',
  './index.html',
  './theme.js',
  './app.js',
  './app.css',
  './manifest.json',
  './icons/icon-48.png',
  './icons/icon-72.png',
  './icons/icon-96.png',
  './icons/icon-144.png',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-192.png',
  './icons/icon-maskable-512.png'
].map(path => new URL(path, self.registration.scope).href);

const STATIC_ASSETS = new Set(SHELL_ASSETS);
// The page, scripts and styles are network-first so an update never mixes old and new files.
const DOCUMENT_ASSETS = new Set(SHELL_ASSETS.slice(0, 5));

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then(cache => Promise.allSettled(
        SHELL_ASSETS.map(url => cache.add(url))
      ))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_NAME);
    const hasShell = await cache.match(SHELL_ASSETS[0]) || await cache.match(SHELL_ASSETS[1]);
    if (hasShell) {
      const keys = await caches.keys();
      // Migrate only known legacy app caches; leave other apps' caches alone.
      await Promise.all(keys.filter(k => k !== CACHE_NAME
        && (k.startsWith(CACHE_PREFIX) || /^solar-forecast-v[1-5]$/.test(k)))
        .map(k => caches.delete(k)));
    }
    await self.clients.claim();
  })());
});

async function storeResponse(cache, request, response) {
  if (response.ok && response.type !== 'opaque' && !response.redirected) {
    // A full cache must not turn a successful network response into an error.
    try { await cache.put(request, response.clone()); } catch (e) { /* best effort */ }
  }
  return response;
}

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  // APIs, unrelated pages and unknown URLs must never enter the offline cache.
  if (!STATIC_ASSETS.has(url.href)) return;

  event.respondWith((async () => {
    const cache = await caches.open(CACHE_NAME);
    if (DOCUMENT_ASSETS.has(url.href)) {
      try {
        return await storeResponse(cache, request, await fetch(request));
      } catch (e) {
        const cached = await cache.match(request)
          || await cache.match(SHELL_ASSETS[1])
          || await cache.match(SHELL_ASSETS[0]);
        return cached || Response.error();
      }
    }

    const cached = await cache.match(request);
    if (cached) return cached;
    return storeResponse(cache, request, await fetch(request));
  })());
});
