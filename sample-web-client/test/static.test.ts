/**
 * Static serving and the traversal guard.
 *
 * The browser chooses the URL, so containment has to be enforced, not assumed —
 * these tests are the only thing standing between `public/` and `server.ts`.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { boot } from './helpers.ts';

test('serves the UI shell and its modules', async (t) => {
  const b = await boot();
  t.after(() => b.dispose());

  const index = await b.fetch('/');
  assert.equal(index.status, 200);
  assert.match(index.headers.get('content-type') ?? '', /text\/html/);
  const html = await index.text();
  assert.match(html, /dirijen/);
  assert.match(html, /\/app\.js/);
  // The UI must be served from the same origin as the API (no CORS surface).
  assert.match(html, /\/styles\.css/);

  const app = await b.fetch('/app.js');
  assert.equal(app.status, 200);
  assert.match(app.headers.get('content-type') ?? '', /javascript/);

  const module = await b.fetch('/ui/dom.js');
  assert.equal(module.status, 200);

  const css = await b.fetch('/styles.css');
  assert.equal(css.status, 200);
  assert.match(css.headers.get('content-type') ?? '', /text\/css/);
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
  assert.match(await res.text(), /dirijen/);

  // ...but a missing asset is honestly missing.
  const asset = await b.fetch('/missing.js');
  assert.equal(asset.status, 404);
});