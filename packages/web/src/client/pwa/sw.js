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
 *   - navigations: stale-while-revalidate — warm reloads paint from the
 *     cached shell instantly (no network wait on slow remote links) while
 *     the fresh HTML updates the cache in the background for the next load.
 *     The update is atomic-ish: the new HTML is cached only AFTER the
 *     versioned assets it references (`app.js?v=…`, `globals.css?v=…`,
 *     `theme-init.js?v=…`) have been fetched and cached, so an offline
 *     reload can never receive new HTML pointing at missing hashed assets
 *     (a deploy rotates those hashes; the previous consistent shell stays).
 *   - assets:      stale-while-revalidate, refreshed in the background
 *   - `/api/*`:    never cached (live wire data)
 */
const VERSION = '__DIRIJEN_BUILD_VERSION__';
const CACHE_PREFIX = 'dirijen-shell-';
const CACHE_NAME = `${CACHE_PREFIX}${VERSION}`;

const PRECACHE_URLS = __DIRIJEN_PRECACHE__;

// Runtime-cache bounds: browsing lazily-loaded chunks/assets must
// never grow CacheStorage without limit for the tab's lifetime.
const MAX_CACHE_ENTRIES = 200;
const MAX_CACHE_BYTES = 100 * 1024 * 1024;

// Precached shell URLs (and the offline HTML fallback) are never evicted.
const PROTECTED_HREFS = new Set(
  [...PRECACHE_URLS, '/index.html', '/'].map((url) => new URL(url, self.location.origin).href),
);

function isProtected(key) {
  const href = typeof key === 'string' ? new URL(key, self.location.origin).href : key.url;
  return PROTECTED_HREFS.has(href);
}

/**
 * Evict oldest-first (Cache.keys() insertion order) until the cache holds at
 * most MAX_CACHE_ENTRIES entries and at most ~MAX_CACHE_BYTES by
 * Content-Length where present. Best-effort only: any failure here must
 * never change what the fetch handler returns.
 */
async function enforceCacheCaps(cache) {
  try {
    const keys = await cache.keys();
    if (keys.length === 0) return;

    const sizes = [];
    let totalBytes = 0;
    for (const key of keys) {
      let size = 0;
      try {
        const response = await cache.match(key);
        const parsed = Number.parseInt(response?.headers.get('content-length') ?? '', 10);
        if (Number.isFinite(parsed) && parsed > 0) size = parsed;
      } catch {
        size = 0;
      }
      sizes.push(size);
      totalBytes += size;
    }

    let excessEntries = keys.length - MAX_CACHE_ENTRIES;
    for (let i = 0; i < keys.length; i += 1) {
      if (excessEntries <= 0 && totalBytes <= MAX_CACHE_BYTES) break;
      if (isProtected(keys[i])) continue;
      try {
        if (await cache.delete(keys[i])) {
          totalBytes -= sizes[i];
          if (excessEntries > 0) excessEntries -= 1;
        }
      } catch {
        // Skip this entry; eviction retries on the next put.
      }
    }
  } catch {
    // Quota/eviction failures are non-fatal by design.
  }
}

/** `cache.put` + cap enforcement; a quota failure never masks the response. */
async function cachePutCapped(cache, key, response) {
  try {
    await cache.put(key, response);
  } catch {
    return;
  }
  await enforceCacheCaps(cache);
}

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

function offlineResponse() {
  return new Response('Offline', { status: 503, headers: { 'content-type': 'text/plain' } });
}

/**
 * Same-origin versioned asset URLs referenced by fetched HTML
 * (`/app.js?v=…`, either quote style, any attribute order). Only `?v=` URLs
 * are shell-versioned by the build; unversioned references (manifest, icons)
 * are not part of the mixed-version hazard and are left to their own paths.
 */
function referencedVersionedAssetUrls(html) {
  const urls = new Set();
  const attributePattern = /\b(?:src|href)\s*=\s*(["'])([^"']+)\1/gi;
  for (const match of html.matchAll(attributePattern)) {
    const raw = match[2];
    if (raw === undefined) continue;
    if (!raw.startsWith('/') || raw.startsWith('//')) continue;
    const url = raw.split('#')[0];
    if (!/[?&]v=/.test(url)) continue;
    urls.add(url);
  }
  return [...urls];
}

/**
 * Cache a freshly fetched navigation response WITHOUT ever exposing a
 * mixed-version shell: fetch + cache every versioned asset the new HTML
 * references first, and only then replace the cached `/index.html`. If any
 * asset fetch fails (offline, 404 mid-deploy), the previous HTML stays
 * cached — it references the previous, still-cached asset URLs.
 *
 * The response is cloned before anything reads its body, so callers can
 * still return the original response to the page (cold `networkFirst`
 * loads are not delayed waiting for the background asset revalidation).
 */
async function cacheNavigationResponse(cache, response) {
  const htmlForCache = response.clone();
  const htmlForParse = response.clone();
  let html;
  try {
    html = await htmlForParse.text();
  } catch {
    return;
  }
  const assetUrls = referencedVersionedAssetUrls(html);
  try {
    await Promise.all(
      assetUrls.map(async (url) => {
        const request = new Request(url, { cache: 'reload' });
        const asset = await fetch(request);
        if (!asset.ok) throw new Error(`shell asset ${url} failed to revalidate`);
        await cache.put(request, asset);
      }),
    );
  } catch {
    return;
  }
  await cachePutCapped(cache, '/index.html', htmlForCache);
}

async function networkFirst(request) {
  const cache = await caches.open(CACHE_NAME);
  try {
    const response = await fetch(request);
    // Cache in the background (gated on the HTML's versioned assets, above);
    // returning the network response now keeps cold loads unblocked.
    if (response.ok) void cacheNavigationResponse(cache, response);
    return response;
  } catch {
    return (await cache.match('/index.html')) ?? (await cache.match('/')) ?? offlineResponse();
  }
}

/**
 * Navigation stale-while-revalidate: a cached shell paints immediately
 * (network-independent warm reloads — no 150–300 ms RTT wait under a remote
 * link) while the network fetch refreshes `/index.html` in the background.
 * Cold visits (nothing cached) fall through to the network-first path.
 */
async function navigationStaleWhileRevalidate(request) {
  const cache = await caches.open(CACHE_NAME);
  const cached = (await cache.match('/index.html')) ?? (await cache.match('/'));
  if (cached === undefined) return networkFirst(request);
  void fetch(request)
    .then(async (response) => {
      if (response.ok) await cacheNavigationResponse(cache, response);
    })
    .catch(() => undefined);
  return cached;
}

function isImmutableAsset(request) {
  const { pathname } = new URL(request.url);
  return pathname.startsWith('/chunks/');
}

async function cacheFirst(request) {
  const cache = await caches.open(CACHE_NAME);
  const cached = await cache.match(request);
  if (cached !== undefined) return cached;
  try {
    const response = await fetch(request);
    if (response.ok) await cachePutCapped(cache, request, response.clone());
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
      if (response.ok) await cachePutCapped(cache, request, response.clone());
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
    event.respondWith(navigationStaleWhileRevalidate(request));
    return;
  }
  event.respondWith(isImmutableAsset(request) ? cacheFirst(request) : staleWhileRevalidate(request));
});

/*
 * Attention notifications shown through the worker (browsers without the
 * `Notification` constructor). Focus a window and let it open the ask.
 */
self.addEventListener('notificationclick', (event) => {
  const { tag } = event.notification;
  event.notification.close();
  event.waitUntil(
    (async () => {
      const [client] = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      if (client === undefined) {
        await self.clients.openWindow('/');
        return;
      }
      await client.focus();
      client.postMessage({ type: 'dirijen:notification-click', tag });
    })(),
  );
});
