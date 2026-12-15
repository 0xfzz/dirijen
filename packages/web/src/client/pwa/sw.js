/*
 * Service worker for the Dirijen PWA.
 *
 * This file is a template: `build.mjs` substitutes the build-version
 * placeholder with a content hash of the emitted app shell and writes
 * `public/sw.js`. A new build therefore produces a new `CACHE_NAME`, so
 * activation can delete every older cache instead of serving a stale bundle
 * forever.
 *
 * The precache list is injected at build time too: `index.html` points at
 * `app.js?v=<hash>` / `globals.css?v=<hash>`, so the worker must cache those
 * exact URLs. A new build yields new URLs, which is what makes the next load
 * fetch the fresh bundle instead of a stale cache hit.
 *
 * Strategy:
 *   - navigations: network first (fresh HTML), cached shell as offline fallback
 *   - assets:      stale-while-revalidate, refreshed in the background
 *   - `/api/*`:    never cached (live wire data)
 */
const VERSION = '__DIRIJEN_BUILD_VERSION__';
const CACHE_PREFIX = 'dirijen-shell-';
const CACHE_NAME = `${CACHE_PREFIX}${VERSION}`;

const PRECACHE_URLS = __DIRIJEN_PRECACHE__;

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE_NAME);
      // Revalidate every precache URL instead of trusting stale `immutable`
      // entries already sitting in the browser HTTP cache.
      const precache = PRECACHE_URLS.map((url) => new Request(url, { cache: 'reload' }));
      await cache.addAll(precache);
      // Take over from the previous build immediately instead of waiting for
      // every tab to close.
      await self.skipWaiting();
    })(),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      // A fresh build activated: drop every shell cache that is not ours.
      const stale = (await caches.keys()).filter(
        (name) => name.startsWith(CACHE_PREFIX) && name !== CACHE_NAME,
      );
      await Promise.all(stale.map((name) => caches.delete(name)));
      await self.clients.claim();
    })(),
  );
});

/** Only same-origin, cacheable GETs outside the API surface are intercepted. */
function shouldHandle(request) {
  if (request.method !== 'GET') return false;
  if (request.headers.has('range')) return false;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return false;
  if (url.pathname.startsWith('/api/')) return false;
  if (url.pathname === '/sw.js') return false;
  return true;
}

async function networkFirst(request) {
  const cache = await caches.open(CACHE_NAME);
  try {
    const response = await fetch(request);
    if (response.ok) await cache.put('/index.html', response.clone());
    return response;
  } catch {
    return (
      (await cache.match('/index.html')) ??
      (await cache.match('/')) ??
      new Response('Offline', { status: 503, headers: { 'content-type': 'text/plain' } })
    );
  }
}

function isImmutableAsset(request) {
  const { pathname } = new URL(request.url);
  return pathname.startsWith('/chunks/') || pathname.startsWith('/file-viewer/');
}

async function cacheFirst(request) {
  const cache = await caches.open(CACHE_NAME);
  const cached = await cache.match(request);
  if (cached !== undefined) return cached;
  try {
    const response = await fetch(request);
    if (response.ok) await cache.put(request, response.clone());
    return response;
  } catch {
    return new Response('Offline', { status: 503, headers: { 'content-type': 'text/plain' } });
  }
}

async function staleWhileRevalidate(request) {
  const cache = await caches.open(CACHE_NAME);
  const cached = await cache.match(request);
  const network = fetch(request)
    .then(async (response) => {
      if (response.ok) await cache.put(request, response.clone());
      return response;
    })
    .catch(() => null);

  if (cached !== undefined) return cached;
  const response = await network;
  return response ?? new Response('Offline', { status: 503, headers: { 'content-type': 'text/plain' } });
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (!shouldHandle(request)) return;
  if (request.mode === 'navigate') {
    event.respondWith(networkFirst(request));
    return;
  }
  event.respondWith(isImmutableAsset(request) ? cacheFirst(request) : staleWhileRevalidate(request));
});
