// v10 — 2026-09-16
// CacheStorage is shared by every app on an origin, including GitHub Pages.
const CACHE_PREFIX = `solar-forecast:${self.registration.scope}:`;
const CACHE_NAME = `${CACHE_PREFIX}v10`;
const CHART_URL = 'https://cdnjs.cloudflare.com/ajax/libs/Chart.js/4.4.1/chart.umd.min.js';
const CHART_INTEGRITY = 'sha384-bs/nf9FbdNouRbMiFcrcZfLXYPKiPaGVGplVbv7dLGECccEXDW+S3zjqSKR5ZEaD';

const SHELL_ASSETS = [
  './',
  './index.html',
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

const CDN_ASSETS = [
  CHART_URL,
  'https://fonts.googleapis.com/css2?family=Outfit:wght@400;500;600;700&family=IBM+Plex+Mono:wght@400;500&family=Space+Grotesk:wght@400;500&display=swap'
];
const STATIC_ASSETS = new Set([...SHELL_ASSETS, ...CDN_ASSETS]);
const DOCUMENT_ASSETS = new Set(SHELL_ASSETS.slice(0, 2));

function assetRequest(request) {
  const url = typeof request === 'string' ? request : request.url;
  // Verify executable bytes before precaching as well as on runtime fetches.
  return url === CHART_URL
    ? new Request(request, { integrity: CHART_INTEGRITY, mode: 'cors', credentials: 'omit' })
    : request;
}

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then(cache => Promise.allSettled(
        [...SHELL_ASSETS, ...CDN_ASSETS].map(url => cache.add(assetRequest(url)))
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
  const isFont = url.protocol === 'https:' && url.hostname === 'fonts.gstatic.com'
    && request.destination === 'font';
  // APIs, unrelated pages and unknown URLs must never enter the offline cache.
  if (!STATIC_ASSETS.has(url.href) && !isFont) return;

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
    return storeResponse(cache, request, await fetch(assetRequest(request)));
  })());
});
