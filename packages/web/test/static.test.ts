/**
 * Static serving, the traversal guard, and the boundary the bundle must respect.
 *
 * The browser chooses the URL, so containment has to be enforced, not assumed —
 * these tests are the only thing standing between `public/` and `server.ts`.
 *
 * The shell served here is the **built** app (`build.mjs` output), not source:
 * `npm test` builds first, so what is asserted is what a browser actually gets.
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

  // The UI is served from the same origin as the API (no CORS surface).
  const app = await b.fetch('/app.js');
  assert.equal(app.status, 200);
  assert.match(app.headers.get('content-type') ?? '', /javascript/);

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
 * `src/shared/api.ts` imports core as *types only*, so a correct build must emit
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
});
