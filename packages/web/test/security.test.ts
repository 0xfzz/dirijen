/**
 * Security acceptance (PLAN §8).
 *
 * Most of §8 is proven elsewhere — the token guard and hostile-input handling in
 * `edge.test.ts`, web-root containment in `static.test.ts`, and no-hang on
 * unanswered attention in `edge.test.ts`. What is proven *here* is the part that
 * had no test at all: the bind-time refusal, which is the single most important
 * one, because it is what stops a local chat UI from quietly exposing every
 * session on the machine to the network.
 */

import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { startServer } from '../server.ts';

const HERE = dirname(fileURLToPath(import.meta.url));

test('a non-loopback bind without a token is refused before it listens', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'dirijen-web-sec-'));

  await assert.rejects(
    () => startServer({ host: '0.0.0.0', port: 0, stateDir, quiet: true }),
    (error: unknown) => {
      assert.ok(error instanceof Error);
      // The message must say what to do, not just that it refused.
      assert.match(error.message, /refusing to bind 0\.0\.0\.0 without a token/);
      assert.match(error.message, /--token/);
      return true;
    },
  );

  await rm(stateDir, { recursive: true, force: true });
});

test('a non-loopback bind WITH a token is allowed', async (t) => {
  const stateDir = await mkdtemp(join(tmpdir(), 'dirijen-web-sec-'));
  const server = await startServer({
    host: '0.0.0.0',
    port: 0,
    token: 'a-token',
    stateDir,
    quiet: true,
  });
  t.after(async () => {
    await server.close();
    await rm(stateDir, { recursive: true, force: true });
  });

  // Reachable on loopback, and gated.
  const denied = await fetch(`http://127.0.0.1:${server.port}/api/health`);
  assert.equal(denied.status, 401);

  const allowed = await fetch(`http://127.0.0.1:${server.port}/api/health`, {
    headers: { authorization: 'Bearer a-token' },
  });
  assert.equal(allowed.status, 200);
});

test('loopback is the default and needs no token', async (t) => {
  const stateDir = await mkdtemp(join(tmpdir(), 'dirijen-web-sec-'));
  const server = await startServer({ port: 0, stateDir, quiet: true });
  t.after(async () => {
    await server.close();
    await rm(stateDir, { recursive: true, force: true });
  });

  assert.equal(server.host, '127.0.0.1');
  const res = await fetch(`${server.url}/api/health`);
  assert.equal(res.status, 200);
});

test('the token is accepted as a query parameter for SSE, and never echoed back', async (t) => {
  const stateDir = await mkdtemp(join(tmpdir(), 'dirijen-web-sec-'));
  const server = await startServer({
    port: 0,
    token: 'query-token',
    stateDir,
    quiet: true,
  });
  t.after(async () => {
    await server.close();
    await rm(stateDir, { recursive: true, force: true });
  });

  // A wrong token, and a prefix of the right one, are both rejected — so the
  // comparison is over the whole value.
  for (const bad of ['wrong', 'query-toke', '', 'query-tokenx']) {
    const res = await fetch(`${server.url}/api/health?token=${bad}`);
    assert.equal(res.status, 401, `token '${bad}' must be rejected`);
  }

  const viaQuery = await fetch(`${server.url}/api/health?token=query-token`);
  assert.equal(viaQuery.status, 200);
  const body = await viaQuery.text();
  assert.ok(!body.includes('query-token'), 'the token must not be reflected in a response');

  const html = await fetch(`${server.url}/?token=query-token`);
  assert.ok(!(await html.text()).includes('query-token'), 'the token must not be reflected into the shell');
});

/**
 * A guard, not a style rule.
 *
 * `@phosphor-icons/react` re-exports its icons with extensionless relative
 * specifiers, which `moduleResolution: nodenext` cannot follow. Because
 * `skipLibCheck` swallows the resulting errors, nodenext does not *fail* — it
 * silently makes every icon export `any`, losing all prop checking. That is a
 * quiet, expensive regression, so pin the setting that prevents it.
 */
test('tsconfig keeps the module resolution the vendored icon imports require', async () => {
  const raw = await readFile(join(HERE, '..', 'tsconfig.json'), 'utf8');
  const config = JSON.parse(raw) as { compilerOptions?: Record<string, unknown> };
  const options = config.compilerOptions ?? {};

  assert.equal(
    options.moduleResolution,
    'bundler',
    'moduleResolution must stay "bundler": "nodenext" silently degrades @phosphor-icons/react to `any`',
  );
  assert.ok(
    options.module === 'preserve' || options.module === 'esnext',
    'module must be "preserve" or "esnext" for bundler resolution to be legal',
  );
});
