/**
 * Static serving, the traversal guard, and the boundary the bundle must respect.
 *
 * The browser chooses the URL, so containment has to be enforced, not assumed —
 * these tests are the only thing standing between `public/` and `server.ts`.
 *
 * The shell served here is the **built** app (`build.mjs` output), not source:
 * `bun test` builds first, so what is asserted is what a browser actually gets.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { boot } from './helpers.ts';

test('serves the built UI shell and its two assets', async (t) => {
  const b = await boot();
  t.after(() => b.dispose());

  const index = await b.fetch('/');
  assert.equal(index.status, 200);
  assert.match(index.headers.get('content-type') ?? '', /text\/html/);
  const html = await index.text();
  assert.match(html, /dirijen/i);
  // The mount node and both assets, or every page is blank.
  assert.match(html, /id="root"/);
  assert.match(html, /\/app\.js/);
  assert.match(html, /\/globals\.css/);
  assert.match(html, /\/manifest\.webmanifest/);
  // Every build versions its bundle URLs, so a stale cache entry is never reused.
  assert.match(html, /\/app\.js\?v=[0-9a-f]{12}/);
  assert.match(html, /\/globals\.css\?v=[0-9a-f]{12}/);
  assert.match(html, /\/theme-init\.js\?v=[0-9a-f]{12}/);

  // The UI is served from the same origin as the API (no CORS surface).
  const app = await b.fetch('/app.js');
  assert.equal(app.status, 200);
  assert.match(app.headers.get('content-type') ?? '', /javascript/);
  assert.equal(app.headers.get('cache-control'), 'no-cache');

  const versioned = /\/app\.js\?v=([0-9a-f]{12})/.exec(html)?.[1];
  assert.ok(versioned, 'index.html must version app.js');
  const pinned = await b.fetch(`/app.js?v=${versioned}`);
  assert.equal(pinned.status, 200);
  // `?v=<hash>` makes the URL content-addressed: the browser caches per full
  // URL so a new build changes the URL; serving it immutable avoids a warm
  // reload revalidation RTT. The unversioned path above stays `no-cache`.
  assert.equal(pinned.headers.get('cache-control'), 'public, max-age=31536000, immutable');

  const bundle = await app.text();
  assert.ok(bundle.length > 10_000, 'the bundle is a real build, not a stub');

  const css = await b.fetch('/globals.css');
  assert.equal(css.status, 200);
  assert.match(css.headers.get('content-type') ?? '', /text\/css/);
  const sheet = await css.text();
  // The token layer made it through the Tailwind build.
  assert.match(sheet, /--brand/);
  assert.match(sheet, /--chat-content-max-width/);
});

/**
 * The boundary, proven from the artefact rather than from the source tree.
 *
 * `@dirijen/web-sdk` imports core as *types only*, so a correct build must emit
 * a bundle with **no core code in it at all**. If someone ever turns one of those
 * imports into a value import, this fails — which is exactly when it should.
 */
test('the browser bundle contains no core server code (R1 holds at build time)', async (t) => {
  const b = await boot();
  t.after(() => b.dispose());

  const bundle = await (await b.fetch('/app.js')).text();

  for (const marker of ['createDirijen', 'CONTRACT_VERSION', 'Interface B', 'node:http']) {
    assert.ok(
      !bundle.includes(marker),
      `the browser bundle must not contain ${marker} — the browser speaks interface C, never core`,
    );
  }
});

test('serves an installable PWA shell and a build-versioned service worker', async (t) => {
  const b = await boot();
  t.after(() => b.dispose());

  const manifestRes = await b.fetch('/manifest.webmanifest');
  assert.equal(manifestRes.status, 200);
  assert.match(manifestRes.headers.get('content-type') ?? '', /manifest\+json/);
  const manifest = JSON.parse(await manifestRes.text()) as {
    name?: string;
    start_url?: string;
    icons?: unknown[];
  };
  assert.equal(manifest.start_url, '/');
  assert.ok((manifest.icons ?? []).length >= 2, 'manifest should advertise installable icons');

  const workerRes = await b.fetch('/sw.js');
  assert.equal(workerRes.status, 200);
  assert.match(workerRes.headers.get('content-type') ?? '', /javascript/);
  const worker = await workerRes.text();
  // A placeholder would mean the build forgot to version the cache.
  assert.doesNotMatch(worker, /__DIRIJEN_BUILD_VERSION__/);
  assert.doesNotMatch(worker, /__DIRIJEN_PRECACHE__/);
  assert.match(worker, /const VERSION = '[0-9a-f]{16}'/);
  assert.match(worker, /const CACHE_NAME = `\$\{CACHE_PREFIX\}\$\{VERSION\}`/);
  // The precache must use the same versioned URLs the HTML references, or the
  // first load after a build would miss the cache and the worker would refetch.
  const indexHtml = await (await b.fetch('/')).text();
  for (const asset of ['app.js', 'globals.css', 'theme-init.js']) {
    const versioned = new RegExp(`/${asset.replace('.', '\\.')}\\?v=[0-9a-f]{12}`).exec(indexHtml)?.[0];
    assert.ok(versioned, `index.html must version ${asset}`);
    assert.ok(worker.includes(versioned), `sw.js must precache ${versioned}`);
  }
  // Activation must delete every older build's cache.
  assert.match(worker, /caches\.delete\(/);
  assert.match(worker, /name !== CACHE_NAME/);

  const icon = await b.fetch('/icons/icon-192.png');
  assert.equal(icon.status, 200);
  assert.match(icon.headers.get('content-type') ?? '', /image\/png/);
});

test('HEAD returns headers without a body', async (t) => {
  const b = await boot();
  t.after(() => b.dispose());

  const res = await b.fetch('/', { method: 'HEAD' });
  assert.equal(res.status, 200);
  assert.equal(await res.text(), '');
});

test('refuses to escape the web root', async (t) => {
  const b = await boot();
  t.after(() => b.dispose());

  // Encoded, so the fetch client cannot normalise the traversal away for us.
  for (const attack of ['/%2e%2e/server.ts', '/..%2fserver.ts', '/%2e%2e%2f%2e%2e%2fetc%2fpasswd']) {
    const res = await b.fetch(attack);
    assert.equal(res.status, 404, `${attack} must not be served`);
    const text = await res.text();
    assert.doesNotMatch(text, /startServer/, `${attack} must not leak source`);
    assert.doesNotMatch(text, /root:/, `${attack} must not leak /etc/passwd`);
  }
});

test('unknown api routes answer with the wire error shape', async (t) => {
  const b = await boot();
  t.after(() => b.dispose());

  const res = await b.call('/api/definitely-not-a-route');
  assert.equal(res.status, 404);
  assert.equal(res.body.error.code, 'NOT_FOUND');
  assert.match(res.body.error.message, /no route for GET/);
});

test('an unknown page falls back to the app shell', async (t) => {
  const b = await boot();
  t.after(() => b.dispose());

  // A client-side route (no file extension) must still boot the app.
  const res = await b.fetch('/some/deep/route');
  assert.equal(res.status, 200);
  assert.match(await res.text(), /id="root"/);

  // ...but a missing asset is honestly missing.
  const asset = await b.fetch('/missing.js');
  assert.equal(asset.status, 404);
  assert.equal(
    asset.headers.get('content-type'),
    'text/plain; charset=utf-8',
    'never answer a script with HTML',
  );
  assert.equal(
    asset.headers.get('cache-control'),
    'no-store',
    'a transient missing-asset 404 must never be edge-cached — it has to recover the moment the asset exists',
  );
});
