import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as fc from 'fast-check';
import { Hono } from 'hono';
import { createDisabledAuthService } from '../src/server/auth.ts';
import { HttpError } from '../src/server/http.ts';

function guardedApp(allowedHosts?: readonly string[]): Hono {
  const app = new Hono();
  app.use('*', createDisabledAuthService(allowedHosts === undefined ? {} : { allowedHosts }).middleware());
  app.all('/api/x', (c) => c.json({ ok: true }, 200));
  app.onError((err, c) =>
    err instanceof HttpError ? c.json({ code: err.code }, 403) : c.json({ code: 'UNEXPECTED' }, 500),
  );
  return app;
}

async function statusOf(app: Hono, method: string, headers: Record<string, string>): Promise<number> {
  return (await app.request('http://127.0.0.1:8788/api/x', { method, headers })).status;
}

const label = fc.stringMatching(/^[a-z][a-z0-9-]{0,12}$/);

test('loopback hosts are accepted with or without a port', async () => {
  const app = guardedApp();
  const hosts = ['localhost', 'localhost:8788', 'LOCALHOST', '127.0.0.1:1', '[::1]:8788', '[::1]'];
  for (const host of [...hosts, '[::ffff:127.0.0.1]:80', 'localhost.:8788']) {
    assert.equal(await statusOf(app, 'GET', { host }), 200, host);
  }
});

test('property: a rebound domain is refused for reads and writes', async () => {
  const app = guardedApp();
  await fc.assert(
    fc.asyncProperty(label, label, fc.constantFrom('GET', 'POST', 'DELETE'), async (a, b, method) => {
      for (const host of [`${a}.${b}`, `localhost.${a}.${b}`, `127.0.0.1.${a}`, `${a}@${b}`]) {
        assert.equal(await statusOf(app, method, { host, origin: `http://${host}` }), 403, host);
      }
    }),
    { numRuns: 50 },
  );
});

test('property: cross-site browser mutations are refused', async () => {
  const app = guardedApp();
  const host = '127.0.0.1:8788';
  await fc.assert(
    fc.asyncProperty(label, fc.constantFrom('POST', 'PUT', 'PATCH', 'DELETE'), async (name, method) => {
      assert.equal(await statusOf(app, method, { host, origin: `https://${name}.example.com` }), 403);
      assert.equal(await statusOf(app, method, { host, origin: 'null' }), 403);
      assert.equal(await statusOf(app, method, { host, 'sec-fetch-site': 'cross-site' }), 403);
      assert.equal(await statusOf(app, method, { host, 'sec-fetch-site': 'same-site' }), 403);
    }),
    { numRuns: 25 },
  );
});

test('same-origin browsers and non-browser clients may mutate', async () => {
  const app = guardedApp();
  const host = '127.0.0.1:8788';
  assert.equal(await statusOf(app, 'POST', { host, origin: `http://${host}` }), 200);
  assert.equal(await statusOf(app, 'POST', { host, 'sec-fetch-site': 'same-origin' }), 200);
  assert.equal(await statusOf(app, 'POST', { host }), 200);
});

test('operator-declared hosts are accepted, others stay refused', async () => {
  const app = guardedApp(['dirijen.example.com', 'fd00::1']);
  assert.equal(await statusOf(app, 'GET', { host: 'dirijen.example.com:443' }), 200);
  assert.equal(await statusOf(app, 'GET', { host: '[fd00::1]:8788' }), 200);
  assert.equal(await statusOf(app, 'GET', { host: 'other.example.com' }), 403);
});
