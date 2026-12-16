import assert from 'node:assert/strict';
import { chmod, mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import * as http from 'node:http';
import * as net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { openSqlDatabase } from '@dirijen/runtime';
import * as fc from 'fast-check';
import { Hono } from 'hono';
import { sign } from 'hono/jwt';
import { createAuthRequestHelpers } from '../src/server/auth/http-helpers.ts';
import { createAuthService, createDisabledAuthService } from '../src/server/auth.ts';
import { MetadataCache, TtlCoalescingCache } from '../src/server/caches.ts';
import { createClientState, decorateMode } from '../src/server/client-state.ts';
import { HttpError } from '../src/server/http.ts';
import {
  createBunHttpServer,
  createDefaultHttpServerAdapter,
  createNodeHttpServer,
} from '../src/server/http-server.ts';
import { readPolicyRulesFile } from '../src/server/policy-file.ts';
import { parseGitScopeQuery, requireDirectory } from '../src/server/router.ts';
import { createManagedDirStorage } from '../src/server/shared/managed-dir-storage.ts';
import { importContainedModule, resolveContainedEntry } from '../src/server/shared/module-loader.ts';
import { isAttachmentReferencedInMeta } from '../src/server/state/attachment-correlator.ts';
import { createPaneRegistry } from '../src/server/state/pane-service.ts';
import { openWebDatabase } from '../src/server/state/sqlite-db.ts';
import { createSqliteStateStore } from '../src/server/state/store.ts';
import { createWorkspaceRegistry } from '../src/server/state/workspace-service.ts';
import { createStaticFetch } from '../src/server/static.ts';
import { toMarkdown } from '../src/server/transcript-markdown.ts';
import { createFetchWire } from '../src/server/wire.ts';
import { fcParams } from './setup-fc.ts';

test('server/caches, router, policy-file, and transcript-markdown property & edge invariants', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'web-srv-core-'));
  try {
    // TtlCoalescingCache + MetadataCache
    await fc.assert(
      fc.asyncProperty(
        fc.array(fc.tuple(fc.string({ minLength: 1, maxLength: 8 }), fc.integer()), {
          minLength: 1,
          maxLength: 10,
        }),
        async (pairs) => {
          const now = 1000;
          const cache = new TtlCoalescingCache<number>({ ttlMs: 100, maxEntries: 3, now: () => now });
          for (const [k, v] of pairs) {
            cache.set(`p:${k}`, v);
            assert.equal(cache.peek(`p:${k}`), v);
          }
          assert.ok(cache.size <= 3);
          cache.invalidate(`p:${pairs[0]![0]}`);
          cache.invalidatePrefix('p:');
          assert.equal(cache.size, 0);
          await cache.getOrLoad('a', async () => 1);
          cache.clear();
          assert.equal(cache.size, 0);

          const mc = new MetadataCache({ ttlMs: 100, maxEntries: 4, now: () => now });
          const k = MetadataCache.keyFor('demo', '/workspace');
          mc.set(k, { commands: [], mcpServers: [] });
          assert.ok(mc.peek(k));
          mc.invalidate(k);
          mc.invalidateAdapter('demo');
          assert.equal(mc.peek(k), undefined);
          await mc.getOrLoad(k, async () => ({ commands: [], mcpServers: [] }));
          mc.clear();
          assert.equal(mc.peek(k), undefined);
        },
      ),
      fcParams,
    );

    // router: requireDirectory & parseGitScopeQuery
    await assert.rejects(() => requireDirectory('   '), /non-empty/);
    await assert.rejects(() => requireDirectory(join(dir, 'missing')), /does not exist/);
    assert.throws(() => parseGitScopeQuery('s1', 'bogus', undefined), /uncommitted.*commit/);
    assert.throws(() => parseGitScopeQuery('s1', 'commit', '  '), /required/);
    assert.deepEqual(parseGitScopeQuery('s1', 'commit', 'HEAD~1'), {
      sessionId: 's1',
      mode: 'commit',
      commit: 'HEAD~1',
    });

    // policy-file: missing, invalid JSON, {policy}, {rules}, empty array
    await assert.rejects(() => readPolicyRulesFile(join(dir, 'no.json')), /could not read/);
    const badJson = join(dir, 'bad.json');
    await writeFile(badJson, '{oops');
    await assert.rejects(() => readPolicyRulesFile(badJson), /not valid JSON/);
    const emptyJson = join(dir, 'empty.json');
    await writeFile(emptyJson, JSON.stringify({ rules: [] }));
    await assert.rejects(() => readPolicyRulesFile(emptyJson), /expected a JSON array/);
    const polJson = join(dir, 'pol.json');
    await writeFile(polJson, JSON.stringify({ policy: [{ allow: ['read'] }] }));
    assert.equal((await readPolicyRulesFile(polJson)).length, 1);
    const rulesJson = join(dir, 'rules.json');
    await writeFile(rulesJson, JSON.stringify({ rules: [{ deny: ['write'] }] }));
    assert.equal((await readPolicyRulesFile(rulesJson)).length, 1);

    // transcript-markdown: exercise all block formatters + property checks
    fc.assert(
      fc.property(
        fc.string({ minLength: 1, maxLength: 30 }),
        fc.string({ maxLength: 30 }),
        (text, output) => {
          const md = toMarkdown([
            {
              id: 'm1',
              role: 'assistant',
              agentId: 'ag-1',
              createdAt: 1,
              seq: 1,
              blocks: [
                { type: 'text', text },
                { type: 'diff', path: 'a.ts', change: 'edit', unified: '+a' },
                { type: 'task', taskId: 't1', title: 'Task 1', status: 'done', output },
                { type: 'subagent', agentId: 'sub1', title: 'Sub', status: 'running' },
                {
                  type: 'attention',
                  kind: 'permission',
                  requestId: 'r1',
                  title: 'Perm',
                  status: 'answered',
                  outcome: { ok: true },
                },
                { type: 'plan', title: 'Plan', steps: [{ title: 'Step 1', status: 'pending' }] },
                { type: 'compaction', status: 'completed' },
                { type: 'notice', level: 'info', message: 'note' },
                { type: 'retry', attempt: 2, reason: 'rate limit', willRetry: true },
                { type: 'error', message: 'boom' },
                { type: 'usage', inputTokens: 10 },
                { type: 'usage' },
              ],
            } as never,
          ]);
          assert.ok(md.includes('subagent ag-1'));
          assert.ok(md.includes('**diff**'));
          assert.ok(md.includes('_compaction: completed_'));
          assert.ok(md.includes('**error**: boom'));
        },
      ),
      fcParams,
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('server/auth, http-helpers, and wire error serialization cover all edge branches', async () => {
  // Disabled auth service
  const dis = createDisabledAuthService(false);
  assert.equal(dis.enabled, false);
  assert.equal(dis.refreshTtlSeconds, 0);
  await assert.rejects(() => dis.login({ password: 'x', delivery: 'json', clientIp: '1.1.1.1' }), /disabled/);
  await assert.rejects(
    () => dis.refresh({ refreshToken: 'r', delivery: 'json', clientIp: '1.1.1.1' }),
    /disabled/,
  );
  await dis.logout({});
  const dummyApp = new Hono();
  dummyApp.use('*', dis.middleware());
  dummyApp.get('/p', async (c) =>
    c.json({ sec: dis.isSecureRequest(c), ip: dis.clientIpOf(c), auth: await dis.authenticateRequest(c) }),
  );
  const disRes = await dummyApp.fetch(new Request('http://example.com/p'));
  assert.deepEqual(await disRes.json(), { sec: false, ip: '127.0.0.1', auth: null });

  // Auth helpers edge branches (x-forwarded-proto=http, malformed URL, origin mismatches, requireHeader)
  const helpers = createAuthRequestHelpers({
    trustProxy: true,
    resolveConnInfo: () => ({ remoteAddress: '10.0.0.2', encrypted: false }),
    accessTtlSeconds: 60,
    refreshTtlSeconds: 120,
  });
  const helperApp = new Hono();
  helperApp.onError((err, c) =>
    err instanceof HttpError ? c.json({ code: err.code }, err.status as 403) : c.text('err', 500),
  );
  helperApp.all('/test', (c) => {
    const mode = c.req.header('x-test-mode');
    if (mode === 'bad-url') {
      const fakeC = { req: { header: () => undefined, url: 'not-a-url' } } as unknown as Parameters<
        typeof helpers.isSecureRequest
      >[0];
      return c.json({ sec: helpers.isSecureRequest(fakeC) });
    }
    if (mode === 'bad-origin-expected') {
      const fakeC = {
        req: {
          header: (k: string) => (k === 'origin' ? 'https://example.com' : undefined),
          url: 'not-a-url',
        },
      } as unknown as Parameters<typeof helpers.enforceSameOrigin>[0];
      helpers.enforceSameOrigin(fakeC);
    }
    helpers.enforceSameOrigin(c, { requireHeader: mode === 'require' });
    return c.json({ sec: helpers.isSecureRequest(c), ip: helpers.clientIpOf(c) });
  });
  const rHttp = await helperApp.fetch(
    new Request('https://example.com/test', { headers: { 'x-forwarded-proto': 'http' } }),
  );
  assert.equal((await rHttp.json()).sec, false);
  const rBadUrl = await helperApp.fetch(
    new Request('http://example.com/test', { headers: { 'x-test-mode': 'bad-url' } }),
  );
  assert.equal((await rBadUrl.json()).sec, false);
  const rBadOrigin = await helperApp.fetch(
    new Request('http://example.com/test', { headers: { origin: 'not a url' } }),
  );
  assert.equal(rBadOrigin.status, 403);
  const rCrossOrigin = await helperApp.fetch(
    new Request('http://example.com/test', {
      headers: { origin: 'https://evil.example.com', 'x-forwarded-host': 'example.com' },
    }),
  );
  assert.equal(rCrossOrigin.status, 403);
  const rExp = await helperApp.fetch(
    new Request('http://example.com/test', { headers: { 'x-test-mode': 'bad-origin-expected' } }),
  );
  assert.equal(rExp.status, 403);
  const rReqHdr = await helperApp.fetch(
    new Request('http://example.com/test', { headers: { 'x-test-mode': 'require' } }),
  );
  assert.equal(rReqHdr.status, 403);

  // Full createAuthService error/pruning/rotation paths
  const dir = await mkdtemp(join(tmpdir(), 'web-auth-edge-'));
  try {
    await assert.rejects(() => createAuthService({ password: '   ', stateDir: dir }), /non-empty passphrase/);
    const authDb = await openWebDatabase(join(dir, 'adb'));
    const fastHasher = {
      saltBytes: 4,
      async hash(pw: string) {
        return new TextEncoder().encode(pw);
      },
      async verify(pw: string, _salt: Uint8Array, digest: Uint8Array) {
        return pw === new TextDecoder().decode(digest);
      },
    };
    const auth = await createAuthService({
      password: 'secret-passphrase',
      passwordHasher: fastHasher,
      webDb: authDb,
      accessTtlSeconds: 60,
      refreshTtlSeconds: 1,
      rateLimitWindowMs: 5000,
      lockoutMs: 5000,
      maxFailedAttemptsPerIp: 2,
    });
    const login = await auth.login({
      password: 'secret-passphrase',
      delivery: 'json',
      clientIp: '127.0.0.9',
    });
    // Transport mismatch
    await assert.rejects(
      () => auth.refresh({ refreshToken: login.refreshToken, delivery: 'cookie', clientIp: '127.0.0.9' }),
      /transport mismatch/,
    );
    // Rotate >32 times to trigger MAX_PREVIOUS_HASHES_PER_FAMILY trim (lines 440-443)
    let curRefresh = login.refreshToken;
    for (let i = 0; i < 34; i += 1) {
      const next = await auth.refresh({ refreshToken: curRefresh, delivery: 'json', clientIp: '127.0.0.10' });
      curRefresh = next.refreshToken;
    }
    // Rate limited on refresh
    await assert.rejects(
      () => auth.refresh({ refreshToken: 'short', delivery: 'json', clientIp: '127.0.0.9' }),
      /invalid refresh token/,
    );
    await assert.rejects(
      () => auth.refresh({ refreshToken: curRefresh, delivery: 'json', clientIp: '127.0.0.9' }),
      /too many authentication attempts/,
    );

    // Invalid claim types in signed JWT using persisted SQLite jwt_secret (lines 279-280)
    const row = authDb.db.prepare('SELECT jwt_secret FROM auth_config WHERE id = 1').get() as
      | { jwt_secret: string }
      | undefined;
    assert.ok(row?.jwt_secret);
    const badTok = await sign(
      {
        sub: 'wrong',
        tokenType: 'access',
        sid: 'x',
        jti: 'j',
        exp: Math.floor(Date.now() / 1000) + 60,
        nbf: Math.floor(Date.now() / 1000),
        iat: Math.floor(Date.now() / 1000),
        iss: 'dirijen-web',
        aud: 'dirijen-web',
      },
      row.jwt_secret,
      'HS256',
    );
    const reqApp = new Hono();
    reqApp.get('/check', async (c) => c.json({ ok: (await auth.authenticateRequest(c)) !== null }));
    const checkRes = await reqApp.fetch(
      new Request('http://example.com/check', { headers: { authorization: `Bearer ${badTok}` } }),
    );
    assert.deepEqual(await checkRes.json(), { ok: false });

    // Create > 100 families to hit MAX_ACTIVE_FAMILIES eviction (lines 226-228)
    for (let i = 0; i < 103; i += 1) {
      await auth.login({
        password: 'secret-passphrase',
        delivery: 'json',
        clientIp: `10.0.${Math.floor(i / 200) + 1}.${(i % 200) + 1}`,
      });
    }
    const expLogin = await auth.login({
      password: 'secret-passphrase',
      delivery: 'json',
      clientIp: '10.0.9.250',
    });
    // Wait >1s for short refreshTtlSeconds to expire, trigger pruneExpiredFamilies on next login() (line 222), then refresh
    await new Promise((r) => setTimeout(r, 1100));
    await assert.rejects(
      () => auth.refresh({ refreshToken: expLogin.refreshToken, delivery: 'json', clientIp: '127.0.0.11' }),
      /expired/,
    );
    await auth.login({ password: 'secret-passphrase', delivery: 'json', clientIp: '10.0.9.251' });
    await auth.close();
    await authDb.close();

    // wire.ts error handler branches (string error, 500 error code, 404 error code+hint, malformed SPA URL)
    const harnessSpec: string = './fixtures/harness.ts';
    const { dirijen } = await import(harnessSpec).catch(() => ({ dirijen: undefined }));
    void dirijen;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }

  // Test createWireApp directly with a minimal stubbed Dirijen/ClientState
  const stateDir = await mkdtemp(join(tmpdir(), 'web-wire-err-'));
  try {
    const db = await openWebDatabase(stateDir);
    const store = createSqliteStateStore(stateDir, db);
    const clientState = await createClientState(
      stateDir,
      store as unknown as Parameters<typeof createClientState>[1],
    );
    const throwMod = {
      name: 'throw-test',
      register(app: Hono) {
        app.get('/api/boom-str', () => {
          throw new Error('plain internal error');
        });
        app.get('/api/boom-internal-code', () => {
          throw Object.assign(new Error('secret path /home/user'), { code: 'ENOENT' });
        });
        app.get('/api/boom-not-found', () => {
          throw Object.assign(new Error('missing item'), { code: 'NOT_FOUND', hint: 'try again' });
        });
      },
    };
    const stubDirijen = {
      adapters: { list: async () => [] },
      sessions: {
        list: async () => [],
        get: async () => {
          throw new Error('no');
        },
        messagesSnapshot: async () => ({ messages: [], headSeq: 0 }),
        getMessages: async () => [],
        subscribe: () => () => {},
      },
      events: {
        subscribe: () => ({
          [Symbol.asyncIterator]: () => ({
            next: async () => ({ done: true, value: undefined }),
            return: async () => ({ done: true, value: undefined }),
          }),
        }),
      },
      attention: { list: () => [] },
      close: async () => {},
    } as never;
    const { fetch: wireFetch, dispose } = createFetchWire({
      dirijen: stubDirijen,
      clientState,
      webRoot: stateDir,
      version: '0.1.0',
      extraModules: [throwMod],
    });
    const rStr = await wireFetch(new Request('http://example.com/api/boom-str'));
    assert.equal(rStr.status, 500);
    const rCode = await wireFetch(new Request('http://example.com/api/boom-internal-code'));
    assert.equal(rCode.status, 500);
    const rNf = await wireFetch(new Request('http://example.com/api/boom-not-found'));
    assert.equal(rNf.status, 404);
    assert.equal((await rNf.json()).error.hint, 'try again');
    const rBadSpa = await wireFetch(new Request('http://example.com/%E0%A4%A'));
    assert.equal(rBadSpa.status, 404);
    dispose();
    await clientState.close();
    await db.close();
  } finally {
    await rm(stateDir, { recursive: true, force: true });
  }
});

test('server/static, http-server (bun+node), shared, and state/* edge branches', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'web-srv-misc-'));
  try {
    // static.ts: gzip, multi-etag, bad encoding, concurrent setCached replacement, LRU eviction (>64), /chunks/ immutable, unreadable, >2MB
    const assetDir = join(dir, 'pub');
    await mkdir(join(assetDir, 'assets'), { recursive: true });
    await mkdir(join(assetDir, 'chunks'), { recursive: true });
    const smallFile = join(assetDir, 'assets', 'app.js');
    await writeFile(smallFile, 'console.log("hello world ");'.repeat(200));
    await writeFile(join(assetDir, 'chunks', 'c.js'), 'export const c = 1;');
    for (let i = 0; i < 66; i += 1) {
      await writeFile(join(assetDir, 'chunks', `f${i}.js`), `export const f${i} = ${i};`);
    }
    const secretFile = join(assetDir, 'locked.txt');
    await writeFile(secretFile, 'top secret '.repeat(200));
    await chmod(secretFile, 0o000);
    const bigFile = join(assetDir, 'big.bin');
    await writeFile(bigFile, Buffer.alloc(2 * 1024 * 1024 + 32, 65));

    const staticFetch = createStaticFetch(assetDir);
    const rGzip = await staticFetch(
      new Request('http://example.com/assets/app.js', { headers: { 'accept-encoding': 'gzip' } }),
      '/assets/app.js',
    );
    assert.equal(rGzip?.headers.get('content-encoding'), 'gzip');
    const etag = rGzip?.headers.get('etag') ?? '';
    const rWrongEtag = await staticFetch(
      new Request('http://example.com/assets/app.js', {
        headers: { 'if-none-match': '"other-1", "other-2"' },
      }),
      '/assets/app.js',
    );
    assert.equal(rWrongEtag?.status, 200);
    const r304 = await staticFetch(
      new Request('http://example.com/assets/app.js', {
        headers: { 'if-none-match': `"other", ${etag.slice(2)}` },
      }),
      '/assets/app.js',
    );
    assert.equal(r304?.status, 304);
    assert.equal(await staticFetch(new Request('http://example.com/bad'), '/%E0%A4%A'), null);
    // Modify mtime + content reliably via utimes so setCached replaces existing entry (lines 107-108)
    await writeFile(smallFile, 'console.log("updated content ");'.repeat(200));
    const futureSec = Date.now() / 1000 + 30;
    await utimes(smallFile, futureSec, futureSec);
    const rRe = await staticFetch(
      new Request('http://example.com/assets/app.js', { headers: { 'accept-encoding': 'gzip' } }),
      '/assets/app.js',
    );
    assert.equal(rRe?.status, 200);
    // Immutable /chunks/ cache-control header (line 54) + cache.get replacement & >64 LRU eviction (lines 107-108, 114-119)
    const rChunk = await staticFetch(new Request('http://example.com/chunks/c.js'), '/chunks/c.js');
    assert.ok(rChunk?.headers.get('cache-control')?.includes('immutable'));
    await Promise.all([
      staticFetch(new Request('http://example.com/chunks/f0.js'), '/chunks/f0.js'),
      staticFetch(new Request('http://example.com/chunks/f0.js'), '/chunks/f0.js'),
    ]);
    for (let i = 1; i < 66; i += 1) {
      await staticFetch(new Request(`http://example.com/chunks/f${i}.js`), `/chunks/f${i}.js`);
    }
    // Unreadable file catch
    if (process.getuid?.() !== 0) {
      assert.equal(await staticFetch(new Request('http://example.com/locked.txt'), '/locked.txt'), null);
    }
    await chmod(secretFile, 0o644);
    // Large file >2MB HEAD + Bun + fallback readFile
    const rBigHead = await staticFetch(
      new Request('http://example.com/big.bin', { method: 'HEAD' }),
      '/big.bin',
    );
    assert.equal(rBigHead?.status, 200);
    const rBigBun = await staticFetch(new Request('http://example.com/big.bin'), '/big.bin');
    assert.equal(rBigBun?.status, 200);
    const staticNoBun = createStaticFetch(assetDir, { bun: null });
    assert.ok(createDefaultHttpServerAdapter(false));
    await assert.rejects(
      () =>
        createBunHttpServer({} as never).listen({ host: '127.0.0.1', port: 0 }, async () => new Response('')),
      /unavailable/,
    );
    const rBigNode = await staticNoBun(new Request('http://example.com/big.bin'), '/big.bin');
    assert.equal(rBigNode?.status, 200);
    await chmod(bigFile, 0o000);
    if (process.getuid?.() !== 0) {
      assert.equal(await staticNoBun(new Request('http://example.com/big.bin'), '/big.bin'), null);
    }
    await chmod(bigFile, 0o644);

    // http-server: non-EADDRINUSE error on Bun + EADDRINUSE + full Node HTTP adapter exercise
    await assert.rejects(
      () =>
        createBunHttpServer({
          serve() {
            throw new Error('bun serve boom');
          },
        } as never).listen({ host: '127.0.0.1', port: 0 }, async () => new Response('')),
      /bun serve boom/,
    );
    const bunSrv = await createBunHttpServer().listen(
      { host: '127.0.0.1', port: 0 },
      async () => new Response('ok'),
    );
    await assert.rejects(
      () =>
        createBunHttpServer().listen(
          { host: '127.0.0.1', port: bunSrv.port },
          async () => new Response('no'),
        ),
      /already in use/,
    );
    await bunSrv.close();

    const nodeSrv = await createNodeHttpServer().listen({ host: '127.0.0.1', port: 0 }, async (req) => {
      const path = new URL(req.url).pathname;
      if (path === '/err') throw new Error('handler boom');
      if (path === '/stream') {
        const rs = new ReadableStream({
          start(ctrl) {
            ctrl.enqueue(new TextEncoder().encode('chunk-1'));
            ctrl.close();
          },
        });
        return new Response(rs, { status: 200 });
      }
      if (path === '/big-stream') {
        const rs = new ReadableStream({
          start(ctrl) {
            ctrl.enqueue(new Uint8Array(4 * 1024 * 1024));
            ctrl.close();
          },
        });
        return new Response(rs, { status: 200 });
      }
      const headers = new Headers();
      headers.append('set-cookie', 'a=1');
      headers.append('set-cookie', 'b=2');
      const txt = req.method === 'POST' ? await req.text() : 'get-ok';
      return new Response(txt, { status: 200, headers });
    });
    await assert.rejects(
      () =>
        createNodeHttpServer().listen(
          { host: '127.0.0.1', port: nodeSrv.port },
          async () => new Response(''),
        ),
      /already in use/,
    );
    if (process.getuid?.() !== 0) {
      await assert.rejects(
        () => createNodeHttpServer().listen({ host: '127.0.0.1', port: 1 }, async () => new Response('')),
        /.+/,
      );
    }
    // Raw TCP duplicate header ('Set-Cookie') to trigger Array.isArray(req.headers[k]) (line 111) + mid-stream destroy (157-158)
    await new Promise<void>((resolveTcp) => {
      const sock = net.connect(nodeSrv.port, '127.0.0.1', () => {
        sock.write(
          'GET /ok HTTP/1.1\r\nHost: 127.0.0.1\r\nSet-Cookie: a=1\r\nSet-Cookie: b=2\r\nConnection: close\r\n\r\n',
        );
      });
      sock.resume();
      sock.on('end', () => resolveTcp());
      sock.on('error', () => resolveTcp());
    });
    const slowNodeSrv = await createNodeHttpServer().listen({ host: '127.0.0.1', port: 0 }, async () => {
      let sent = 0;
      return new Response(
        new ReadableStream({
          async pull(ctrl) {
            sent += 1;
            ctrl.enqueue(new Uint8Array(512).fill(65));
            await new Promise((r) => setTimeout(r, 5));
            if (sent >= 30) ctrl.close();
          },
        }),
        { status: 200 },
      );
    });
    await new Promise<void>((resolveAbort) => {
      const req = http.request(`${slowNodeSrv.url}/slow`, (res) => {
        res.once('data', () => {
          req.destroy();
          setTimeout(resolveAbort, 80);
        });
      });
      req.on('error', () => resolveAbort());
      req.end();
    });
    await slowNodeSrv.close();
    assert.equal(
      await (
        await fetch(`${nodeSrv.url}/ok`, { headers: { cookie: ['a=1', 'b=2'] as unknown as string } })
      ).text(),
      'get-ok',
    );
    assert.equal(await (await fetch(`${nodeSrv.url}/ok`, { method: 'POST', body: 'echo' })).text(), 'echo');
    assert.equal((await fetch(`${nodeSrv.url}/ok`, { method: 'HEAD' })).status, 200);
    assert.equal(await (await fetch(`${nodeSrv.url}/stream`)).text(), 'chunk-1');
    const acAbort = new AbortController();
    const slowStream = new ReadableStream({
      start(ctrl) {
        let i = 0;
        const t = setInterval(() => {
          i += 1;
          try {
            ctrl.enqueue(new Uint8Array(64 * 1024));
            if (i >= 30) {
              clearInterval(t);
              ctrl.close();
            }
          } catch {
            clearInterval(t);
          }
        }, 2);
      },
    });
    void slowStream;
    const bigRes = await fetch(`${nodeSrv.url}/big-stream`);
    assert.equal((await bigRes.arrayBuffer()).byteLength, 4 * 1024 * 1024);
    const partialBig = await fetch(`${nodeSrv.url}/big-stream`, { signal: acAbort.signal });
    const rdr = partialBig.body?.getReader();
    await rdr?.read();
    acAbort.abort();
    await rdr?.cancel().catch(() => {});
    assert.equal((await fetch(`${nodeSrv.url}/err`)).status, 500);
    await nodeSrv.close();

    // shared/managed-dir-storage + shared/module-loader
    const nullStor = createManagedDirStorage(null, 'test');
    assert.throws(() => nullStor.assertManaged('/tmp/x'), /not inside/);
    const mRoot = join(dir, 'mod-root');
    await mkdir(mRoot, { recursive: true });
    assert.equal(resolveContainedEntry(join(dir, 'no-root'), './a.js'), null);
    assert.equal(resolveContainedEntry(mRoot, './missing.js'), null);
    const modPath = join(mRoot, 'entry.mjs');
    await writeFile(modPath, 'export const v = 42;\n');
    const mod = await importContainedModule<{ v: number }>(modPath);
    assert.equal(mod.v, 42);
    await importContainedModule(join(mRoot, 'not-on-disk.mjs')).catch(() => {});

    // state/sqlite-db: legacy DB missing panes_json triggers ALTER TABLE
    const alterDir = join(dir, 'alter-db');
    await mkdir(alterDir, { recursive: true });
    const rawSql = await openSqlDatabase(join(alterDir, 'dirijen.db'));
    rawSql.exec(
      'CREATE TABLE IF NOT EXISTS workspaces (id TEXT PRIMARY KEY, name TEXT NOT NULL, created_at INTEGER NOT NULL);',
    );
    rawSql.close();
    const migratedDb = await openWebDatabase(alterDir);
    await migratedDb.close();
    await migratedDb.close(); // idempotent close

    // state/store: legacy workspaces.json + ui-sessions.json migration + malformed JSON rows + transaction rollback
    const legDir = join(dir, 'leg-db');
    await mkdir(legDir, { recursive: true });
    await writeFile(
      join(legDir, 'workspaces.json'),
      JSON.stringify([null, { id: '  ' }, { id: 'ws_1', name: 'One', createdAt: 10 }, { id: 'ws_imported' }]),
    );
    await writeFile(
      join(legDir, 'ui-sessions.json'),
      JSON.stringify({
        s_valid: {
          workspaceId: 'ws_1',
          seen: true,
          unreadTurn: false,
          archived: true,
          promptAttachments: {
            '1': { attachments: [{ id: 'a1', name: 'f.txt', mediaType: 'text/plain', size: 1 }] },
          },
        },
        s_orphan: {
          workspaceId: 'ws_missing',
          unreadTurn: true,
          turnAttachments: { t1: { attachments: [] } },
        },
      }),
    );
    const legDb = await openWebDatabase(legDir);
    const legStore = createSqliteStateStore(legDir, legDb);
    // Also insert malformed JSON into tables to test corruption-tolerant load()
    const initLoaded = await legStore.load();
    assert.ok(initLoaded.workspaces.some((w) => w.id === 'ws_1'));
    legDb.db.exec(`
      UPDATE workspaces SET panes_json = '{bad-json' WHERE id = 'ws_1';
      UPDATE session_meta SET prompt_attachments_json = '{bad-json' WHERE session_id = 's_valid';
      INSERT INTO panes (id, name, session_ids_json, settings_json, created_at) VALUES ('p_bad', 'Bad', '{bad', '{bad', 1);
      INSERT INTO panes (id, name, session_ids_json, settings_json, created_at) VALUES ('p_filt', 'Filt', '[1, "s_valid"]', NULL, 2);
      INSERT INTO prompt_drafts (session_id, text, references_json, updated_at) VALUES ('s_valid', 'draft', '{bad', 1);
    `);
    const repaired = await legStore.load();
    assert.ok(repaired.panes?.some((p) => p.id === 'p_filt' && p.sessionIds.includes('s_valid')));
    assert.ok(repaired.panes?.some((p) => p.id === 'p_bad'));
    // Legacy transaction rollback when ui-sessions contains a null entry (lines 151-152)
    const rbDir = join(dir, 'leg-rollback');
    await mkdir(rbDir, { recursive: true });
    await writeFile(join(rbDir, 'ui-sessions.json'), JSON.stringify({ s_null: null }));
    const rbDb = await openWebDatabase(rbDir);
    const rbStore = createSqliteStateStore(rbDir, rbDb);
    await assert.rejects(() => rbStore.load());
    await rbDb.close();
    assert.deepEqual(legStore.getDraft?.('s_valid')?.references, []);
    // Empty draft deletes row
    assert.equal(legStore.saveDraft?.('s_valid', '', []), null);
    legStore.recordPromptHistory?.('s_valid', 'ws_1', '  ');
    legStore.recordPromptHistory?.('s_valid', 'ws_1', 'hello');
    legStore.recordPromptHistory?.('s_valid', 'ws_1', 'hello'); // dedupe
    assert.ok((legStore.listPromptHistory?.({ workspaceId: 'ws_1', q: 'ell' }).length ?? 0) >= 1);
    assert.equal(
      isAttachmentReferencedInMeta(
        [
          {
            promptAttachments: {
              '1': { attachments: [{ id: 'a1', name: 'x', mediaType: 'text/plain', size: 1 }] },
            },
          },
        ],
        'a1',
      ),
      true,
    );
    assert.equal(
      isAttachmentReferencedInMeta(
        [
          {
            promptAttachments: {
              '1': { attachments: [{ id: 'a1', name: 'x', mediaType: 'text/plain', size: 1 }] },
            },
          },
        ],
        'missing-att',
      ),
      false,
    );
    // Forced save rollback on JSON serialization error after BEGIN IMMEDIATE
    await assert.rejects(() =>
      legStore.save({
        workspaces: [
          {
            id: 'w1',
            name: 'x',
            createdAt: 1,
            panes: [
              {
                toJSON() {
                  throw new Error('json fail');
                },
              } as never,
            ],
          },
        ],
        meta: {},
      }),
    );

    // workspace-service & pane-service & client-state error/edge paths
    const wsReg = createWorkspaceRegistry({ persist: async () => {}, onWorkspaceDeleted: () => {} });
    wsReg.seedFromLoaded([
      {
        id: 'ws_a',
        name: 'A',
        createdAt: 1,
        panes: [
          { id: 'p1', name: 'P', sessionIds: [], createdAt: 1 },
          { id: 'p1', name: 'Dup', sessionIds: [], createdAt: 1 },
        ],
      },
    ]);
    await assert.rejects(() => wsReg.createWorkspace({ name: '   ' }), /non-empty/);
    await wsReg.createWorkspace({ name: 'Valid' });
    await wsReg.updateWorkspace('ws_1', {
      panes: [{ id: 'p_rm', name: 'P', sessionIds: ['s_old'], createdAt: 1 }],
    });
    wsReg.removeSessionFromPanes('s_old');
    await wsReg.updateWorkspace('ws_1', { panes: [] });
    await assert.rejects(() => wsReg.updateWorkspace('ws_1', { name: '  ' }), /non-empty/);
    await assert.rejects(() => wsReg.deleteWorkspace('nope'), /no workspace/);

    // client-state save failure logging + workspace deletion cascading + legacy turnAttachments + reconcile
    const failingStore = {
      async load() {
        return {
          workspaces: [
            {
              id: 'ws_keep',
              name: 'Keep',
              createdAt: 1,
              panes: [
                {
                  id: 'p_keep',
                  name: 'P',
                  sessionIds: ['s_old'],
                  createdAt: 1,
                  settings: {
                    template: 'solo',
                    slots: ['s_old', 'bad'],
                    sizes: { s0: 50, invalid: 200 },
                    maximizedSessionId: 's_old',
                  },
                },
              ],
            },
            { id: 'ws_drop', name: 'Drop', createdAt: 2 },
          ],
          meta: {
            s_old: {
              workspaceId: 'ws_keep',
              unreadTurn: false,
              turnAttachments: {
                turn_1: { attachments: [{ id: 'att1', name: 'x.txt', mediaType: 'text/plain', size: 2 }] },
              },
            },
            s_drop: { workspaceId: 'ws_drop', unreadTurn: false },
          },
        };
      },
      async save() {
        throw new Error('disk full');
      },
    };
    const cs = await createClientState(dir, failingStore as never);
    // Test normalizePaneSettings edge branches & duplicate pane errors via createPaneRegistry
    const paneReg = createPaneRegistry({ persist: async () => {} });
    paneReg.seedFromLoaded([
      null as never,
      { id: '', name: '' } as never,
      {
        id: 'p_empty_cfg',
        name: 'E',
        sessionIds: [],
        createdAt: 1,
        settings: { template: 'bogus' as never, slots: [], sizes: {}, maximizedSessionId: 'nope' },
      },
      { id: 'p_x', name: 'X', sessionIds: Array.from({ length: 20 }, (_, i) => `s_${i}`), createdAt: 1 },
    ]);
    await paneReg.createPane({ id: 'p_ok', name: 'OK', sessionIds: [] });
    await assert.rejects(() => paneReg.createPane({ id: 'p_ok', name: 'Dup' }), /already exists/);
    await assert.rejects(
      () => paneReg.createPane({ name: 'BadSess', sessionIds: ['missing-s'] }, new Set(['ok-s'])),
      /does not exist/,
    );
    await assert.rejects(
      () =>
        paneReg.createPane({
          name: 'TooMany',
          sessionIds: ['1', '2', '3', '4', '5', '6', '7', '8', '9', '10'],
        }),
      /more than/,
    );
    assert.throws(() => paneReg.getPane('missing-p'), /no pane/);
    assert.throws(
      () =>
        cs.decorateSession({
          id: 's_unowned',
          adapterId: 'demo',
          cwd: '/w',
          state: 'idle',
          updatedAt: 1,
        } as never),
      /no valid workspace/,
    );
    await assert.rejects(
      () =>
        cs.markSeen({ id: 's_unowned', state: 'idle', adapterId: 'demo', cwd: '/w', updatedAt: 1 } as never),
      /no valid workspace/,
    );
    // Legacy turnId collision vs unique turnId decoration
    const decMsgs = cs.decorateMessages('s_old', [
      {
        id: 'm1',
        role: 'user',
        seq: 1,
        turnId: 'turn_1',
        createdAt: 1,
        blocks: [{ type: 'text', text: 'hi' }],
      } as never,
      {
        id: 'm2',
        role: 'user',
        seq: 2,
        turnId: 'turn_1',
        createdAt: 2,
        blocks: [{ type: 'text', text: 'hi2' }],
      } as never,
    ]);
    assert.equal(decMsgs.length, 2);
    // Trigger enqueuePersist catching save error
    await assert.rejects(() => cs.deleteWorkspace('ws_drop'), /disk full/);
    // Trigger pendingTurns + bindSeq (with attachment) + cancel + reconcile
    const tracker = cs.preparePromptAttachments('s_old', 0, 'hello', [
      { id: 'att-new', name: 'a.txt', mediaType: 'text/plain', size: 3 },
    ]);
    await tracker.bindSeq(1).catch(() => {});
    const tracker2 = cs.preparePromptAttachments('s_old', 1, 'hello2', [
      { id: 'att-new2', name: 'b.txt', mediaType: 'text/plain', size: 3 },
    ]);
    await cs
      .reconcilePendingAttachments('s_old', [
        { stream: 'runtime', seq: 2, event: { type: 'prompt.submitted', text: 'hello2' } } as never,
      ])
      .catch(() => {});
    tracker2.cancel();
    await cs.close();
    await legDb.close();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

// Pinned regression: a mode id naming an Object.prototype member must take
// the undecorated fallback, not prototype-supplied copy.
test('regression: decorateMode falls back for Object.prototype mode ids', () => {
  for (const id of ['constructor', 'toString', '__proto__']) {
    assert.deepEqual(decorateMode({ id }), { id, name: id });
  }
  assert.equal(decorateMode({ id: 'ask' }).name, 'Ask');
});
