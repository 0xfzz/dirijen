/**
 * Security, authentication, and hardening acceptance tests for `@dirijen/web`.
 *
 * Covers:
 *   - Fail-closed startup guard (every bind requires auth unless `--no-auth` on loopback)
 *   - Password file loading
 *   - Complete API gating (all `/api/*` endpoints including 404 probe paths return 401)
 *   - Hardened HTTP security headers (strict CSP, X-Frame-Options, nosniff, no-store)
 *   - Short-lived HS256 JWT access tokens (expiry, signature tamper, alg=none rejection)
 *   - Single-use rotating refresh tokens (SHA-256 hashed at rest, replay reuse
 *     detection revoking the entire session family, persistence across restarts)
 *   - Cookie + Bearer dual delivery with strict transport separation
 *   - Same-origin / `Sec-Fetch-Site` CSRF guard for cookie-authenticated requests
 *   - Sliding-window login rate limiting & spoofed `X-Forwarded-For` protection
 *   - Immediate logout revocation across both refresh and access tokens
 */

import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { stripJsonc } from '@dirijen/exec';
import { openSqlDatabase } from '@dirijen/runtime';
import { sign } from 'hono/jwt';
import { loadCliEnvFiles, resolveCliStartOptions, startServer } from '../server.ts';
import { demoSpec } from './fixtures/spec.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const fixtureArgs = {
  wrappers: { adapters: [], adapterSpecs: [] },
  adapterSpecs: [demoSpec({ fast: true, noPermission: true })],
  pluginSources: [],
};

function cookieMapFromHeaders(headers: Headers): Map<string, { value: string; attrs: string }> {
  const map = new Map<string, { value: string; attrs: string }>();
  const getSetCookie = (headers as unknown as { getSetCookie?: () => string[] }).getSetCookie;
  const list = typeof getSetCookie === 'function' ? getSetCookie.call(headers) : [];
  for (const raw of list) {
    const [pair, ...rest] = raw.split(';');
    if (!pair) continue;
    const eq = pair.indexOf('=');
    if (eq <= 0) continue;
    const name = pair.slice(0, eq).trim();
    const value = pair.slice(eq + 1).trim();
    map.set(name, { value, attrs: rest.join('; ').toLowerCase() });
  }
  return map;
}

test('default boot without credentials or --no-auth refuses to start even on loopback', async (t) => {
  const stateDir = await mkdtemp(join(tmpdir(), 'dirijen-web-sec-'));
  t.after(() => rm(stateDir, { recursive: true, force: true }));

  await assert.rejects(
    () => startServer({ port: 0, stateDir, quiet: true, ...fixtureArgs }),
    /refusing to start on 127\.0\.0\.1 without authentication/,
  );

  await assert.rejects(
    () => startServer({ host: '0.0.0.0', port: 0, stateDir, noAuth: true, quiet: true, ...fixtureArgs }),
    /refusing to bind 0\.0\.0\.0 with --no-auth/,
  );

  await assert.rejects(
    () => startServer({ port: 0, stateDir, password: '   ', quiet: true, ...fixtureArgs }),
    /refusing to start/,
  );
});

test('non-loopback bind with passphrase succeeds and gates every API surface', async (t) => {
  const stateDir = await mkdtemp(join(tmpdir(), 'dirijen-web-sec-'));
  const pwFile = join(stateDir, 'pw.txt');
  await writeFile(pwFile, 'hunter2-correct-horse\n', { mode: 0o600 });

  const server = await startServer({
    host: '0.0.0.0',
    port: 0,
    passwordFile: pwFile,
    stateDir,
    quiet: true,
    ...fixtureArgs,
  });
  t.after(async () => {
    await server.close();
    await rm(stateDir, { recursive: true, force: true });
  });

  const base = `http://127.0.0.1:${server.port}`;

  // Public auth status shows auth is enabled and currently unauthenticated.
  const statusRes = await fetch(`${base}/api/auth/status`);
  assert.equal(statusRes.status, 200);
  assert.deepEqual(await statusRes.json(), { authEnabled: true, authenticated: false });

  // Every operational API route AND unknown probe paths must answer 401, never 200 or 404.
  for (const path of [
    '/api/health',
    '/api/info',
    '/api/sessions',
    '/api/workspaces',
    '/api/logs',
    '/api/nonexistent-probe',
  ]) {
    const denied = await fetch(`${base}${path}`);
    assert.equal(denied.status, 401, `${path} must return 401 unauthenticated`);
  }

  // Static app shell loads with strict CSP & clickjacking headers so browsers can show Login UI.
  const shell = await fetch(`${base}/`);
  assert.equal(shell.status, 200);
  assert.equal(shell.headers.get('x-frame-options'), 'DENY');
  assert.equal(shell.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(shell.headers.get('referrer-policy'), 'no-referrer');
  const csp = shell.headers.get('content-security-policy') ?? '';
  assert.match(csp, /script-src 'self'/);
  assert.match(csp, /frame-ancestors 'none'/);
  assert.ok(!csp.includes("'unsafe-inline' ;") && !csp.includes("script-src 'self' 'unsafe-inline'"));
});

test('loopback opt-out works only when explicitly requested via noAuth', async (t) => {
  const stateDir = await mkdtemp(join(tmpdir(), 'dirijen-web-sec-'));
  const server = await startServer({ port: 0, noAuth: true, stateDir, quiet: true, ...fixtureArgs });
  t.after(async () => {
    await server.close();
    await rm(stateDir, { recursive: true, force: true });
  });

  assert.equal(server.host, '127.0.0.1');
  const status = await (await fetch(`${server.url}/api/auth/status`)).json();
  assert.deepEqual(status, { authEnabled: false, authenticated: true });
  assert.equal((await fetch(`${server.url}/api/health`)).status, 200);
});

test('JWT access tokens validate signature, algorithm, and short TTL expiry', async (t) => {
  const stateDir = await mkdtemp(join(tmpdir(), 'dirijen-web-sec-'));
  const server = await startServer({
    port: 0,
    password: 'super-secret-passphrase',
    stateDir,
    auth: { accessTtlSeconds: 1 },
    quiet: true,
    ...fixtureArgs,
  });
  t.after(async () => {
    await server.close();
    await rm(stateDir, { recursive: true, force: true });
  });

  const loginRes = await fetch(`${server.url}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ password: 'super-secret-passphrase', tokenDelivery: 'json' }),
  });
  assert.equal(loginRes.status, 200);
  const { accessToken } = (await loginRes.json()) as { accessToken: string; refreshToken: string };
  assert.equal(accessToken.split('.').length, 3);

  // Immediately valid.
  assert.equal(
    (await fetch(`${server.url}/api/health`, { headers: { authorization: `Bearer ${accessToken}` } })).status,
    200,
  );

  // Tampered payload / wrong signature / alg=none rejected.
  const parts = accessToken.split('.');
  const tamperedPayload = Buffer.from(
    JSON.stringify({ sub: 'owner', sid: 'fake', exp: 9999999999 }),
  ).toString('base64url');
  const forged = `${parts[0]}.${tamperedPayload}.${parts[2]}`;
  assert.equal(
    (await fetch(`${server.url}/api/health`, { headers: { authorization: `Bearer ${forged}` } })).status,
    401,
  );
  const algNoneHeader = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
  assert.equal(
    (
      await fetch(`${server.url}/api/health`, {
        headers: { authorization: `Bearer ${algNoneHeader}.${parts[1]}.` },
      })
    ).status,
    401,
  );
  const wrongKeyToken = await sign(
    { sub: 'owner', sid: 'x', tokenType: 'access' },
    'wrong-signing-key',
    'HS256',
  );
  assert.equal(
    (await fetch(`${server.url}/api/health`, { headers: { authorization: `Bearer ${wrongKeyToken}` } }))
      .status,
    401,
  );

  // Short-lived access token expires promptly after accessTtlSeconds.
  await new Promise((r) => setTimeout(r, 1200));
  assert.equal(
    (await fetch(`${server.url}/api/health`, { headers: { authorization: `Bearer ${accessToken}` } })).status,
    401,
  );
});

test('refresh tokens rotate once, detect reuse by revoking the whole family, hash at rest, and survive restart', async (t) => {
  const stateDir = await mkdtemp(join(tmpdir(), 'dirijen-web-sec-'));
  let server = await startServer({
    port: 0,
    password: 'rotation-test-secret',
    stateDir,
    quiet: true,
    ...fixtureArgs,
  });

  const cleanup = async () => {
    await server.close();
    await rm(stateDir, { recursive: true, force: true });
  };
  t.after(cleanup);

  const loginRes = await fetch(`${server.url}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ password: 'rotation-test-secret', tokenDelivery: 'json' }),
  });
  assert.equal(loginRes.status, 200);
  const s1 = (await loginRes.json()) as { accessToken: string; refreshToken: string };
  assert.ok(s1.refreshToken.startsWith('drj_rt_'));

  // Auth state on disk in SQLite must NEVER store the plaintext refresh token.
  const db = openSqlDatabase(join(stateDir, 'dirijen.db'), { readonly: true });
  const rows = db.prepare('SELECT current_token_hash, previous_token_hashes_json FROM auth_families').all();
  db.close();
  const persistedRaw = JSON.stringify(rows);
  assert.ok(!persistedRaw.includes(s1.refreshToken), 'raw refresh token must be hashed before disk storage');

  // Rotate RT1 -> RT2.
  const rotRes = await fetch(`${server.url}/api/auth/refresh`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ refreshToken: s1.refreshToken }),
  });
  assert.equal(rotRes.status, 200);
  const s2 = (await rotRes.json()) as { accessToken: string; refreshToken: string };
  assert.notEqual(s2.refreshToken, s1.refreshToken);

  // Restart server with the same stateDir: RT2 and AT2 must still be valid!
  await server.close();
  server = await startServer({
    port: 0,
    password: 'rotation-test-secret',
    stateDir,
    quiet: true,
    ...fixtureArgs,
  });

  assert.equal(
    (await fetch(`${server.url}/api/health`, { headers: { authorization: `Bearer ${s2.accessToken}` } }))
      .status,
    200,
  );

  // Replay attack using old RT1 triggers reuse detection and kills the entire family.
  const replay = await fetch(`${server.url}/api/auth/refresh`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ refreshToken: s1.refreshToken }),
  });
  assert.equal(replay.status, 401);
  assert.equal(((await replay.json()) as { error: { code: string } }).error.code, 'AUTH_REFRESH_REUSED');

  // Both RT2 and AT2 are now immediately revoked too!
  const rt2AfterCompromise = await fetch(`${server.url}/api/auth/refresh`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ refreshToken: s2.refreshToken }),
  });
  assert.equal(rt2AfterCompromise.status, 401);

  const at2AfterCompromise = await fetch(`${server.url}/api/health`, {
    headers: { authorization: `Bearer ${s2.accessToken}` },
  });
  assert.equal(at2AfterCompromise.status, 401);
});

test('cookie mode separates tokens, enforces CSRF origin checks, and sets Secure behind HTTPS proxy', async (t) => {
  const stateDir = await mkdtemp(join(tmpdir(), 'dirijen-web-sec-'));
  const server = await startServer({
    port: 0,
    password: 'cookie-csrf-password',
    stateDir,
    trustProxy: true,
    quiet: true,
    ...fixtureArgs,
  });
  t.after(async () => {
    await server.close();
    await rm(stateDir, { recursive: true, force: true });
  });

  // Simulated Cloudflare / Nginx HTTPS proxy headers.
  const loginRes = await fetch(`${server.url}/api/auth/login`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      host: 'dirijen.example.com',
      'x-forwarded-proto': 'https',
      origin: 'https://dirijen.example.com',
      'sec-fetch-site': 'same-origin',
    },
    body: JSON.stringify({ password: 'cookie-csrf-password' }),
  });
  assert.equal(loginRes.status, 200);
  const body = (await loginRes.json()) as Record<string, unknown>;
  assert.equal(body['refreshToken'], undefined, 'cookie login must never expose refreshToken in JSON body');

  const cookies = cookieMapFromHeaders(loginRes.headers);
  const atCookie = cookies.get('dirijen_at');
  const rtCookie = cookies.get('dirijen_rt');
  assert.ok(atCookie && rtCookie);
  assert.match(atCookie.attrs, /httponly/);
  assert.match(atCookie.attrs, /samesite=lax/);
  assert.match(atCookie.attrs, /path=\/api/);
  assert.match(atCookie.attrs, /secure/);
  assert.match(rtCookie.attrs, /httponly/);
  assert.match(rtCookie.attrs, /samesite=strict/);
  assert.match(rtCookie.attrs, /path=\/api\/auth/);
  assert.match(rtCookie.attrs, /secure/);

  const atHeader = `dirijen_at=${atCookie.value}`;
  const rtHeader = `dirijen_rt=${rtCookie.value}`;

  // GET with HttpOnly cookie works natively (e.g., browser <img> / attachment downloads).
  assert.equal((await fetch(`${server.url}/api/health`, { headers: { cookie: atHeader } })).status, 200);

  // Cross-site POST with valid cookie MUST be rejected with 403 CSRF_REJECTED.
  const csrfPost = await fetch(`${server.url}/api/workspaces`, {
    method: 'POST',
    headers: {
      cookie: atHeader,
      host: 'dirijen.example.com',
      'x-forwarded-proto': 'https',
      origin: 'https://evil.example',
      'sec-fetch-site': 'cross-site',
      'content-type': 'application/json',
    },
    body: JSON.stringify({ name: 'pwned', cwd: '/tmp' }),
  });
  assert.equal(csrfPost.status, 403);

  const csrfRefresh = await fetch(`${server.url}/api/auth/refresh`, {
    method: 'POST',
    headers: {
      cookie: rtHeader,
      origin: 'https://evil.example',
      'sec-fetch-site': 'cross-site',
      'content-type': 'application/json',
    },
    body: '{}',
  });
  assert.equal(csrfRefresh.status, 403);

  // Same-origin refresh rotates cleanly.
  const sameOriginRefresh = await fetch(`${server.url}/api/auth/refresh`, {
    method: 'POST',
    headers: {
      cookie: rtHeader,
      host: 'dirijen.example.com',
      'x-forwarded-proto': 'https',
      origin: 'https://dirijen.example.com',
      'sec-fetch-site': 'same-origin',
      'content-type': 'application/json',
    },
    body: '{}',
  });
  assert.equal(sameOriginRefresh.status, 200);
  const rotatedCookies = cookieMapFromHeaders(sameOriginRefresh.headers);
  const rt2 = rotatedCookies.get('dirijen_rt')?.value ?? '';
  assert.ok(rt2 !== '' && rt2 !== rtCookie.value);

  // Cross-site logout carrying a body token cannot bypass cookie CSRF.
  const csrfLogout = await fetch(`${server.url}/api/auth/logout`, {
    method: 'POST',
    headers: {
      cookie: `dirijen_rt=${rt2}`,
      origin: 'https://evil.example',
      'sec-fetch-site': 'cross-site',
      'content-type': 'text/plain',
    },
    body: JSON.stringify({ refreshToken: 'dummy-token' }),
  });
  assert.equal(csrfLogout.status, 403);

  // Logout revokes family and clears cookies immediately.
  const logoutRes = await fetch(`${server.url}/api/auth/logout`, {
    method: 'POST',
    headers: {
      cookie: `dirijen_rt=${rt2}`,
      host: 'dirijen.example.com',
      'x-forwarded-proto': 'https',
      origin: 'https://dirijen.example.com',
      'sec-fetch-site': 'same-origin',
    },
  });
  assert.equal(logoutRes.status, 204);
  assert.equal((await fetch(`${server.url}/api/health`, { headers: { cookie: atHeader } })).status, 401);
});

test('login rate limiter blocks brute force and ignores spoofed X-Forwarded-For unless trustProxy is enabled', async (t) => {
  const stateDir = await mkdtemp(join(tmpdir(), 'dirijen-web-sec-'));
  const server = await startServer({
    port: 0,
    password: 'correct-horse-battery',
    stateDir,
    auth: { maxFailedAttemptsPerIp: 3, rateLimitWindowMs: 10_000, lockoutMs: 10_000 },
    quiet: true,
    ...fixtureArgs,
  });
  t.after(async () => {
    await server.close();
    await rm(stateDir, { recursive: true, force: true });
  });

  // 3 wrong attempts with different spoofed X-Forwarded-For values still trip per-socket IP limit.
  for (let i = 0; i < 3; i += 1) {
    const res = await fetch(`${server.url}/api/auth/login`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-forwarded-for': `203.0.113.${i + 1}`,
      },
      body: JSON.stringify({ password: 'wrong' }),
    });
    assert.equal(res.status, 401);
  }

  // 4th attempt (even with correct passphrase!) is blocked with 429 RATE_LIMITED.
  const blocked = await fetch(`${server.url}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ password: 'correct-horse-battery' }),
  });
  assert.equal(blocked.status, 429);
  assert.ok(Number(blocked.headers.get('retry-after')) >= 1);
  assert.equal(((await blocked.json()) as { error: { code: string } }).error.code, 'RATE_LIMITED');
});

/**
 * A guard, not a style rule.
 *
 * `@phosphor-icons/react` re-exports its icons with extensionless relative
 * specifiers, which `moduleResolution: nodenext` cannot follow.
 */
async function loadResolvedTsconfigOptions(filePath: string): Promise<Record<string, unknown>> {
  const raw = await readFile(filePath, 'utf8');
  const config = JSON.parse(stripJsonc(raw)) as {
    extends?: string;
    compilerOptions?: Record<string, unknown>;
  };
  const inherited =
    typeof config.extends === 'string'
      ? await loadResolvedTsconfigOptions(join(dirname(filePath), config.extends))
      : {};
  return { ...inherited, ...(config.compilerOptions ?? {}) };
}

test('tsconfig keeps the module resolution the vendored icon imports require', async () => {
  const options = await loadResolvedTsconfigOptions(join(HERE, '..', 'tsconfig.json'));

  assert.equal(
    options['moduleResolution'],
    'bundler',
    'moduleResolution must stay "bundler": "nodenext" silently degrades @phosphor-icons/react to `any`',
  );
  assert.ok(
    options['module'] === 'preserve' || options['module'] === 'esnext',
    'module must be "preserve" or "esnext" for bundler resolution to be legal',
  );
});

test('CLI loads .env files cleanly without overriding existing env or CLI flags', async (t) => {
  const tempDir = await mkdtemp(join(tmpdir(), 'dirijen-env-'));
  t.after(() => rm(tempDir, { recursive: true, force: true }));

  const envPath = join(tempDir, '.env');
  await writeFile(
    envPath,
    [
      'DIRIJEN_WEB_HOST=0.0.0.0',
      'DIRIJEN_WEB_PORT=9123',
      'DIRIJEN_WEB_PASSWORD=env-file-secret',
      'DIRIJEN_WEB_TRUST_PROXY=true',
      'DIRIJEN_WEB_ACCESS_TTL_SECONDS=600',
      'DIRIJEN_WEB_RATE_LIMIT_MAX_PER_IP=5',
    ].join('\n'),
    'utf8',
  );

  // Snapshot all DIRIJEN_* env vars and restore unconditionally on teardown.
  const saved = new Map(
    Object.entries(process.env).filter(([k]) => k.startsWith('DIRIJEN_WEB_') || k === 'DIRIJEN_STATE_DIR'),
  );
  const mutatedKeys = new Set<string>([
    ...saved.keys(),
    'DIRIJEN_WEB_HOST',
    'DIRIJEN_WEB_PORT',
    'DIRIJEN_WEB_PASSWORD',
    'DIRIJEN_WEB_TRUST_PROXY',
    'DIRIJEN_WEB_ACCESS_TTL_SECONDS',
    'DIRIJEN_WEB_RATE_LIMIT_MAX_PER_IP',
  ]);
  t.after(() => {
    for (const key of mutatedKeys) {
      const prev = saved.get(key);
      if (prev === undefined) delete process.env[key];
      else process.env[key] = prev;
    }
  });
  for (const key of mutatedKeys) delete process.env[key];

  process.env['DIRIJEN_WEB_PORT'] = '9999';
  loadCliEnvFiles(envPath);

  assert.equal(process.env['DIRIJEN_WEB_HOST'], '0.0.0.0');
  assert.equal(process.env['DIRIJEN_WEB_PORT'], '9999', 'existing env var must win over .env');

  const resolved = resolveCliStartOptions(['--port', '7777', '--password', 'cli-secret'], process.env);
  assert.equal(resolved.host, '0.0.0.0');
  assert.equal(resolved.port, 7777, 'CLI flag must win over env');
  assert.equal(resolved.password, 'cli-secret', 'CLI flag must win over env');
  assert.equal(resolved.trustProxy, true);
  assert.deepEqual(resolved.auth, { accessTtlSeconds: 600, maxFailedAttemptsPerIp: 5 });

  assert.throws(() => loadCliEnvFiles(join(tempDir, 'missing.env')), /env file not found/);
});

test('startServer stores global .dirijen runtime state under HOME rather than server directory', async (t) => {
  const fakeHome = await mkdtemp(join(tmpdir(), 'dirijen-fake-home-'));
  const callerCwd = await mkdtemp(join(tmpdir(), 'dirijen-caller-cwd-'));
  t.after(() => rm(fakeHome, { recursive: true, force: true }));
  t.after(() => rm(callerCwd, { recursive: true, force: true }));

  const prevEnvState = process.env['DIRIJEN_STATE_DIR'];
  const prevHome = process.env['HOME'];
  delete process.env['DIRIJEN_STATE_DIR'];
  process.env['HOME'] = fakeHome;
  t.after(() => {
    if (prevEnvState !== undefined) process.env['DIRIJEN_STATE_DIR'] = prevEnvState;
    if (prevHome !== undefined) process.env['HOME'] = prevHome;
  });

  const server = await startServer({
    port: 0,
    cwd: callerCwd,
    noAuth: true,
    quiet: true,
    ...fixtureArgs,
  });
  try {
    const expectedDb = join(fakeHome, '.dirijen', 'dirijen.db');
    const info = await stat(expectedDb);
    assert.ok(info.isFile(), 'expected dirijen.db inside $HOME/.dirijen');
  } finally {
    await server.close();
  }
});
