import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as fc from 'fast-check';
import { MESSAGES_SEQ_HEADER, MESSAGES_TRUNCATED_HEADER, messagesQuery } from '../src/client/api/index.ts';
import { createClient } from '../src/client/index.ts';
import { describeError } from '../src/client/runtime/errors.ts';
import { createHttpTransport, query, WireError } from '../src/client/runtime/http-transport.ts';
import {
  COMPACT_VIEWPORT_WIDTH,
  getViewportWidth,
  isCoarsePointer,
  isCompactViewport,
  isViewportAtLeast,
  isViewportBelow,
  isWideViewport,
  matchesMediaQuery,
  shouldSubmitPromptOnEnter,
} from '../src/client/runtime/responsive.ts';
import { browserStorage, loadShellLayout, saveShellLayout } from '../src/client/runtime/shell-layout.ts';
import {
  createBrowserStorage,
  createMemoryStorage,
  type KeyValueStorage,
  readJsonStorage,
  readStorageItem,
  removeStorageItem,
  writeJsonStorage,
  writeStorageItem,
} from '../src/client/runtime/storage.ts';
import { fcParams } from './setup-fc.ts';
import { fixtureFor } from './wire-fixtures.ts';

test('client/runtime/errors & responsive: describeError, viewport checks, and Enter submit rules', async () => {
  assert.equal(describeError(new WireError(400, 'BAD', 'Bad input')), 'Bad input');
  assert.equal(describeError(new WireError(400, 'BAD', 'Bad input', 'Fix it')), 'Bad input — Fix it');
  assert.equal(describeError(new Error('boom')), 'boom');
  assert.equal(describeError(42), '42');
  assert.equal(new WireError(401, 'UNAUTHORIZED', 'nope').isUnauthorized, true);
  assert.equal(new WireError(400, 'BAD', 'nope').isUnauthorized, false);

  await fc.assert(
    fc.property(
      fc.integer({ min: 100, max: 2000 }),
      fc.integer({ min: 100, max: 2000 }),
      fc.constantFrom<'portrait' | 'landscape'>('portrait', 'landscape'),
      (w, h, orient) => {
        const expected = w <= COMPACT_VIEWPORT_WIDTH || (orient === 'landscape' && h <= 500);
        assert.equal(isCompactViewport(w, h, orient), expected);
        assert.equal(isWideViewport(w), w >= 900);
      },
    ),
    fcParams,
  );

  assert.equal(
    shouldSubmitPromptOnEnter({ key: 'a', shiftKey: false, metaKey: false, ctrlKey: false }, false),
    false,
  );
  assert.equal(
    shouldSubmitPromptOnEnter(
      { key: 'Enter', shiftKey: false, metaKey: false, ctrlKey: false, isComposing: true },
      false,
    ),
    false,
  );
  assert.equal(
    shouldSubmitPromptOnEnter({ key: 'Enter', shiftKey: false, metaKey: true, ctrlKey: false }, true),
    true,
  );
  assert.equal(
    shouldSubmitPromptOnEnter({ key: 'Enter', shiftKey: false, metaKey: false, ctrlKey: false }, true),
    false,
  );
  assert.equal(
    shouldSubmitPromptOnEnter({ key: 'Enter', shiftKey: true, metaKey: false, ctrlKey: false }, false),
    false,
  );
  assert.equal(
    shouldSubmitPromptOnEnter({ key: 'Enter', shiftKey: false, metaKey: false, ctrlKey: false }, false),
    true,
  );

  // Simulated browser window with and without matchMedia
  const hadWindow = 'window' in globalThis;
  const origWindow = (globalThis as { window?: unknown }).window;
  try {
    (globalThis as { window?: unknown }).window = {
      innerWidth: 960,
      matchMedia: (q: string) => ({ matches: q.includes('coarse') || q.includes('min-width: 768') }),
    };
    assert.equal(getViewportWidth(), 960);
    assert.equal(matchesMediaQuery('(pointer: coarse)'), true);
    assert.equal(isCoarsePointer(), true);
    assert.equal(isViewportAtLeast(768), true);
    assert.equal(isViewportBelow(1024), true);

    (globalThis as { window?: unknown }).window = { innerWidth: 800 };
    assert.equal(isViewportAtLeast(768), true);
    assert.equal(matchesMediaQuery('(x)', true), true);
  } finally {
    if (hadWindow) {
      (globalThis as { window?: unknown }).window = origWindow;
    } else {
      delete (globalThis as { window?: unknown }).window;
    }
  }
});

test('client/runtime/storage & shell-layout: memory, browser, error tolerance, and fast-check round-trip', async () => {
  const mem = createMemoryStorage();
  writeStorageItem(mem, 'k1', 'v1');
  assert.equal(readStorageItem(mem, 'k1'), 'v1');
  writeJsonStorage(mem, 'j1', { a: 1 });
  assert.deepEqual(readJsonStorage(mem, 'j1'), { a: 1 });
  const decodeA = (value: unknown): { a: number } => {
    if (typeof value !== 'object' || value === null || Array.isArray(value))
      throw new Error('expected object');
    const a = Reflect.get(value, 'a');
    if (typeof a !== 'number') throw new Error('expected numeric a');
    return { a };
  };
  assert.deepEqual(readJsonStorage(mem, 'j1', decodeA), { a: 1 });
  writeJsonStorage(mem, 'wrong-shape', { a: 'one' });
  assert.equal(readJsonStorage(mem, 'wrong-shape', decodeA), null);
  writeJsonStorage(mem, 'array-shape', [1]);
  assert.equal(readJsonStorage(mem, 'array-shape', decodeA), null);
  writeStorageItem(mem, 'bad', '{not-json');
  assert.equal(readJsonStorage(mem, 'bad'), null);
  assert.equal(readJsonStorage(mem, 'bad', decodeA), null);
  assert.equal(readJsonStorage(mem, 'missing'), null);
  assert.equal(readJsonStorage(mem, 'missing', decodeA), null);
  removeStorageItem(mem, 'k1');
  assert.equal(readStorageItem(mem, 'k1'), null);

  const throwingStorage: KeyValueStorage = {
    getItem() {
      throw new Error('denied');
    },
    setItem() {
      throw new Error('quota');
    },
    removeItem() {
      throw new Error('denied');
    },
  };
  assert.equal(readStorageItem(throwingStorage, 'x'), null);
  writeStorageItem(throwingStorage, 'x', 'y');
  writeJsonStorage(throwingStorage, 'x', { a: 1 });
  removeStorageItem(throwingStorage, 'x');

  // Shell layout invalid payloads & round-trip property
  assert.equal(loadShellLayout(mem), null);
  writeJsonStorage(mem, 'dirijen-web:shell-layout:v2', []);
  assert.equal(loadShellLayout(mem), null);
  writeJsonStorage(mem, 'dirijen-web:shell-layout:v2', { version: 99, sizes: { a: 50 } });
  assert.equal(loadShellLayout(mem), null);
  writeJsonStorage(mem, 'dirijen-web:shell-layout:v2', { version: 1, sizes: null });
  assert.equal(loadShellLayout(mem), null);
  writeJsonStorage(mem, 'dirijen-web:shell-layout:v2', { version: 1, sizes: {} });
  assert.equal(loadShellLayout(mem), null);
  writeJsonStorage(mem, 'dirijen-web:shell-layout:v2', { version: 1, sizes: { a: 200 } });
  assert.equal(loadShellLayout(mem), null);
  saveShellLayout(mem, { a: -5 }); // skips invalid sizes cleanly

  await fc.assert(
    fc.property(
      fc.dictionary(fc.stringMatching(/^[a-z]{1,6}$/), fc.integer({ min: 0, max: 100 }), {
        minKeys: 1,
        maxKeys: 4,
      }),
      (layout) => {
        const plain = { ...layout };
        const s = createMemoryStorage();
        saveShellLayout(s, plain);
        assert.deepEqual(loadShellLayout(s), plain);
      },
    ),
    fcParams,
  );

  assert.equal(typeof browserStorage().getItem, 'function');

  // Browser localStorage access & private-browsing throwing getter fallback
  const hadWindow = 'window' in globalThis;
  const origWindow = (globalThis as { window?: unknown }).window;
  try {
    const fakeLocal = createMemoryStorage();
    (globalThis as { window?: unknown }).window = { localStorage: fakeLocal };
    assert.equal(createBrowserStorage(), fakeLocal);

    const lockedWin = {};
    Object.defineProperty(lockedWin, 'localStorage', {
      get() {
        throw new Error('SecurityError');
      },
    });
    (globalThis as { window?: unknown }).window = lockedWin;
    const fallback = createBrowserStorage();
    writeStorageItem(fallback, 'fb', '1');
    assert.equal(readStorageItem(fallback, 'fb'), '1');
  } finally {
    if (hadWindow) {
      (globalThis as { window?: unknown }).window = origWindow;
    } else {
      delete (globalThis as { window?: unknown }).window;
    }
  }
});

test('client/runtime/http-transport: refresh rotation, BroadcastChannel, navigator.locks, upload, and SSE', async () => {
  assert.equal(query({ a: undefined, b: 1 }), '?b=1');
  assert.equal(query({}), '');

  let failRefresh = false;
  let force401Once = false;
  let sseStep = 0;

  const fakeFetch: typeof fetch = async (input, _init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (url.endsWith('/api/auth/refresh')) {
      if (failRefresh) return new Response('unauthorized', { status: 401 });
      return new Response(JSON.stringify({ accessToken: 'tok_new', expiresAt: Date.now() + 120_000 }), {
        status: 200,
      });
    }
    if (url.includes('/401retry') && force401Once) {
      force401Once = false;
      return new Response(
        JSON.stringify({ error: { code: 'UNAUTHORIZED', message: 'expired', hint: 'relogin' } }),
        {
          status: 401,
        },
      );
    }
    if (url.endsWith('/err-json')) {
      return new Response(JSON.stringify({ error: { code: 'BAD_INPUT', message: 'bad', hint: 'fix' } }), {
        status: 400,
      });
    }
    if (url.endsWith('/err-text')) {
      return new Response('plain fail', { status: 500 });
    }
    if (url.endsWith('/empty')) {
      return new Response('', { status: 200 });
    }
    if (url.endsWith('/text-nonjson')) {
      return new Response('not-json-body', { status: 200 });
    }
    if (url.startsWith('http://localhost/sse')) {
      sseStep += 1;
      if (sseStep === 1) {
        return new Response('unauthorized', { status: 401 });
      }
      if (sseStep === 2) {
        const enc = new TextEncoder();
        const body = new ReadableStream({
          start(ctrl) {
            ctrl.enqueue(enc.encode('data: {bad-json}\n\n'));
            ctrl.enqueue(enc.encode('data: {"seq":5}\n\n'));
            ctrl.close();
          },
        });
        return new Response(body, { status: 200 });
      }
      return new Response('boom', { status: 500 });
    }
    return new Response(JSON.stringify({ ok: true, url }), { status: 200 });
  };

  // Fake window + BroadcastChannel + navigator.locks
  const channels: Array<{ listeners: Array<(e: MessageEvent) => void>; posted: unknown[] }> = [];
  class FakeBroadcastChannel {
    listeners: Array<(e: MessageEvent) => void> = [];
    posted: unknown[] = [];
    constructor(_name: string) {
      channels.push(this);
    }
    addEventListener(_type: string, fn: (e: MessageEvent) => void) {
      this.listeners.push(fn);
    }
    postMessage(msg: unknown) {
      this.posted.push(msg);
      for (const fn of this.listeners) fn({ data: msg } as MessageEvent);
    }
  }

  const origWin = (globalThis as { window?: unknown }).window;
  const origBC = (globalThis as { BroadcastChannel?: unknown }).BroadcastChannel;
  const origNav = globalThis.navigator;
  let unauthCalls = 0;

  try {
    (globalThis as { window?: unknown }).window = {};
    (globalThis as { BroadcastChannel?: unknown }).BroadcastChannel = FakeBroadcastChannel;
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: {
        locks: {
          async request(_name: string, fn: () => Promise<boolean>) {
            return fn();
          },
        },
      },
    });

    const t = createHttpTransport({
      baseUrl: 'http://localhost/',
      token: 'tok_0',
      fetchImpl: fakeFetch,
      onUnauthenticated: () => {
        unauthCalls += 1;
      },
    });

    assert.equal(t.tokenizedUrl(''), '');
    assert.equal(t.tokenizedUrl('https://example.com/a'), 'https://example.com/a');
    assert.equal(t.tokenizedUrl('/api/file'), 'http://localhost/api/file');

    // Broadcast messages + proactive refresh
    for (const fn of channels[0]!.listeners) {
      fn({ data: null } as MessageEvent);
    }
    t.setAccessToken('tok_exp', Date.now() - 1000); // triggers proactive refresh on next request
    force401Once = true;
    await t.call('GET', '/401retry');
    await t.upload('/401retry', new Blob(['x']), 'text/plain');
    force401Once = true;
    await t.upload('/401retry', new Blob(['x']), 'text/plain');

    // Concurrent single-flight refresh + logged-out broadcast
    const [r1, r2] = await Promise.all([t.refreshSession(), t.refreshSession()]);
    assert.equal(r1 && r2, true);
    t.notifyLoggedOut();
    assert.ok(unauthCalls >= 1);

    await assert.rejects(() => t.call('GET', '/err-json'), /fix|bad/);
    await assert.rejects(() => t.call('GET', '/err-text'), /plain fail/);
    assert.equal(await t.call('GET', '/empty'), undefined);
    await assert.rejects(
      () => t.call('GET', '/text-nonjson', undefined, false),
      (error: unknown) => error instanceof WireError && error.code === 'INVALID_RESPONSE',
    );
    assert.equal(await t.call('GET', '/text-nonjson', undefined, true), 'not-json-body');

    // Network error in refresh
    const netErrTransport = createHttpTransport({
      baseUrl: 'http://localhost',
      fetchImpl: (async () => {
        throw new Error('offline');
      }) as unknown as typeof fetch,
    });
    assert.equal(await netErrTransport.refreshSession({ silent: true }), false);

    // SSE stream: 401 -> refresh -> items -> 500 error -> close()
    const seen: Array<{ seq: number }> = [];
    const sseErrors: number[] = [];
    let opened = 0;
    const stream = t.openSseStream<{ seq: number }>({
      buildUrl: (c) => `/sse?since=${c}`,
      decode: (raw) =>
        typeof raw === 'object' && raw !== null && typeof (raw as { seq?: unknown }).seq === 'number'
          ? (raw as { seq: number })
          : { seq: -1 },
      cursorOf: (it) => it.seq,
      onOpen: () => {
        opened += 1;
      },
      onItem: (it) => seen.push(it),
      onError: () => sseErrors.push(1),
    });
    await new Promise((r) => setTimeout(r, 80));
    assert.equal(opened >= 1, true);
    assert.deepEqual(seen, [{ seq: 5 }]);
    assert.ok(stream.lastSeq >= 5);
    stream.close();
    assert.equal(stream.closed, true);

    // Failing SSE refresh invokes onError & closes
    failRefresh = true;
    sseStep = 0;
    const expiredErrs: number[] = [];
    const expStream = t.openSseStream<{ seq: number }>({
      buildUrl: () => '/sse',
      decode: (raw) => raw as { seq: number },
      cursorOf: () => 0,
      onError: () => expiredErrs.push(1),
    });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(expStream.closed, true);
    assert.ok(expiredErrs.length >= 1);
  } finally {
    if (origWin !== undefined) (globalThis as { window?: unknown }).window = origWin;
    else delete (globalThis as { window?: unknown }).window;
    if (origBC !== undefined) (globalThis as { BroadcastChannel?: unknown }).BroadcastChannel = origBC;
    else delete (globalThis as { BroadcastChannel?: unknown }).BroadcastChannel;
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: origNav });
  }
});

test('client/api/*: every WireClient resource method hits its expected endpoint cleanly', async () => {
  const requests: Array<{ method: string; url: string; body?: unknown }> = [];
  const fakeFetch: typeof fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const method = init?.method ?? 'GET';
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
    requests.push({ method, url, ...(body === undefined ? {} : { body }) });
    if (url.includes('/api/events')) {
      const enc = new TextEncoder();
      const body = new ReadableStream({
        start(ctrl) {
          ctrl.enqueue(
            enc.encode(
              'data: {"stream":"plugin","seq":99,"at":1,"sessionId":null,"pluginId":"p","event":{"type":"x"}}\n\n',
            ),
          );
          ctrl.enqueue(
            enc.encode(
              'data: {"stream":"pane","seq":88,"at":1,"sessionId":null,"paneId":"p1","event":{"type":"pane.deleted"}}\n\n',
            ),
          );
          ctrl.enqueue(
            enc.encode(
              'data: {"stream":"agent","seq":7,"at":1,"sessionId":"s1","adapterId":"a1","parentSessionId":null,"event":{"type":"state"}}\n\n',
            ),
          );
          ctrl.close();
        },
      });
      return new Response(body, { status: 200 });
    }
    if (url.includes('/api/logs/stream')) {
      const enc = new TextEncoder();
      const body = new ReadableStream({
        start(ctrl) {
          ctrl.enqueue(
            enc.encode('data: {"id":12,"ts":1,"level":"info","source":"core","message":"hi"}\n\n'),
          );
          ctrl.close();
        },
      });
      return new Response(body, { status: 200 });
    }
    if (url.includes('/export')) return new Response('# export', { status: 200 });
    if (
      method === 'DELETE' &&
      !url.includes('/api/plugins/') &&
      !url.includes('/api/adapters/') &&
      !url.includes('/worktrees')
    )
      return new Response(null, { status: 204 });
    const fixture = fixtureFor(method, url, init?.body);
    return new Response(JSON.stringify(fixture.body), {
      status: fixture.status ?? 200,
      headers: { 'x-dirijen-seq': '11' },
    });
  };

  const c = createClient({ baseUrl: 'http://localhost:8788', fetchImpl: fakeFetch });

  // adapters
  await c.adapters();
  await c.adapter('a1');
  await c.adapterModels('a1', { refresh: true });
  await c.adapterModels('a1');
  await c.adapterQuota('a1');
  await c.adapterNative('a1', { cwd: '/w' });
  await c.adapterCommands('a1', { cwd: '/w' });
  await c.adapterMcpServers('a1', { cwd: '/w' });
  await c.adapterLogin('a1');
  await c.managedAdapters();
  await c.previewAdapter({ path: '/p' } as never);
  await c.installAdapter({ path: '/p' } as never);
  await c.enableAdapter('a1');
  await c.disableAdapter('a1', { force: true });
  await c.disableAdapter('a1');
  await c.reloadAdapter('a1');
  await c.probeAdapter('a1');
  await c.updateAdapterSettings('a1', { x: 1 });
  await c.uninstallAdapter('a1');

  // attachments & attention & auth
  await c.uploadAttachment(new Blob(['img']), { mediaType: 'image/png', name: 'a.png', sessionId: 's1' });
  await c.uploadAttachment(new Blob(['txt']), { mediaType: 'text/plain' });
  await c.deleteAttachment('att_1');
  assert.equal(c.attachmentUrl('/api/att/1'), 'http://localhost:8788/api/att/1');
  await c.attention({ pending: false, sessionId: 's1', kind: 'permission' });
  await c.attention();
  await c.answerAttention('r1', { sessionId: 's1', generation: 1, outcome: { type: 'approved' } } as never);
  await c.authStatus();
  await c.login('pw');
  await c.refreshSession({ silent: true });
  await c.logout();
  await c.kvGet?.('p1', { scope: 'session:s1', key: 'k' });
  await c.kvSet?.('p1', { scope: 'session:s1', key: 'k', value: 1 });
  await c.kvDelete?.('p1', { scope: 'session:s1', key: 'k' });

  // files, git, system, panes, workspaces, policy
  await c.sessionFilesList('s1', { path: 'src', hidden: true });
  await c.sessionFilesList('s1');
  await c.sessionFileRead('s1', 'a.ts');
  await c.sessionFilesSearch('s1', 'foo');
  assert.ok(c.sessionFileDownloadUrl('s1', 'a.ts', true).includes('download=1'));
  assert.equal(c.sessionFileDownloadUrl('s1', 'a.ts').includes('download=1'), false);

  await c.gitContext('s1');
  await c.gitHistory('s1');
  await c.gitStatus('s1', { mode: 'working', commit: 'abc1234' });
  await c.gitPatch('s1', { mode: 'commit', commit: 'abc1234', paths: ['a.ts', 'b.ts'] });
  await c.gitBlob('s1', { mode: 'commit', commit: 'abc1234', side: 'after', path: 'a.ts' });

  await c.health();
  await c.info();
  await c.fsDirs('/w');
  await c.fsDirs();
  await c.fsMkdir({ parent: '/w', name: 'sub' });
  await c.fsFiles({ cwd: '/w', workspaceId: 'ws1', q: 'ts', limit: 5 });

  await c.panes();
  await c.pane('p1');
  await c.createPane({ name: 'P' } as never);
  await c.updatePane('p1', { name: 'P2' } as never);
  await c.deletePane('p1');

  await c.workspaces();
  await c.workspace('w1');
  await c.createWorkspace({ name: 'W', root: '/w' } as never);
  await c.updateWorkspace('w1', { name: 'W2' } as never);
  await c.deleteWorkspace('w1');
  await c.createWorktree('w1', { branch: 'feat' } as never);
  await c.deleteWorktree('w1', { path: '/w/wt' } as never);

  await c.policyExplain({ kind: 'permission' });
  await c.addPolicy([]);
  await c.loadPolicy({ yaml: 'rules: []' } as never);

  // sessions (all 35 methods)
  await c.sessions({ adapterId: 'a1', state: ['idle', 'working'], needingAttention: true });
  await c.sessions({ state: 'idle' });
  await c.sessions();
  await c.session('s1');
  await c.createSession({ adapterId: 'a1', cwd: '/w' });
  await c.deleteSession('s1');
  await c.resumeLatest({ adapterId: 'a1' });
  await c.closeSession('s1');
  await c.setModel('s1', { model: 'm1' });
  await c.setMode('s1', { permissionMode: 'safe' });
  await c.setEffort('s1', { effort: 'high' });
  await c.setConfig('s1', { optionId: 'o', value: 'v' });
  await c.commands('s1');
  await c.mcpServers('s1', { refresh: true });
  await c.mcpServers('s1');
  await c.prepareSession('s1', { warmup: true });
  await c.prepareSession('s1');
  await c.fork('s1', {});
  await c.compact('s1');
  await c.rollback('s1', { turnId: 't1' });
  await c.rename('s1', { title: 'T' });
  await c.archive('s1', { archived: true });
  await c.setWorkspace('s1', { workspaceId: 'w1' });
  await c.shell('s1', { command: 'ls' });
  await c.stopTask('s1', 'tk1');
  await c.seen('s1');
  await c.interrupt('s1');
  await c.steer('s1', { text: 'hi' });
  await c.resume('s1');
  await c.prompt('s1', { text: 'hello' } as never);
  await c.messages('s1', { limit: 10, afterSeq: 1, beforeSeq: 5, roles: ['user', 'assistant'] });
  const snap = await c.messagesSnapshot('s1', {});
  assert.equal(snap.seq, 11);
  await c.nativeHistory('s1', { cursor: 'c1', limit: 20 });
  await c.resumeNative({
    adapterId: 'a1',
    nativeId: 'n1',
    cwd: '/w',
    workspaceId: 'w1',
    title: 'Resumed',
    model: 'm2',
    permissionMode: 'ask',
    effort: 'high',
  });
  assert.deepEqual(requests.find((request) => request.url.endsWith('/api/sessions/resume-native'))?.body, {
    adapterId: 'a1',
    nativeId: 'n1',
    cwd: '/w',
    workspaceId: 'w1',
    title: 'Resumed',
    model: 'm2',
    permissionMode: 'ask',
    effort: 'high',
  });
  assert.equal(await c.exportSession('s1', 'markdown'), '# export');
  assert.equal(await c.exportSession('s1'), '# export');
  await c.getDraft('s1');
  await c.saveDraft('s1', { text: 'd' } as never);
  await c.deleteDraft('s1');
  await c.promptHistory({ sessionId: 's1', workspaceId: 'w1', q: 'hi', limit: 5 });

  // events & logs & logStream (covering plugin/pane 0-cursor vs agent seq cursor)
  const evItems: number[] = [];
  const evStream = c.events({
    sessionId: 's1',
    backfill: false,
    onItem: (item) => evItems.push(item.seq),
  });
  await c.logs({ afterId: 1, level: 'info', source: 'core', limit: 10 });
  const logIds: number[] = [];
  const logStream = c.logStream({
    afterId: 1,
    level: 'info',
    source: 'core',
    limit: 10,
    onEntry: (e) => logIds.push(e.id),
  });
  await new Promise((r) => setTimeout(r, 30));
  evStream.close();
  logStream.close();
  assert.equal(evStream.lastSeq, 7);
  assert.deepEqual(logIds, [12]);
  assert.ok(requests.length >= 80);
});

test('client/api: object-parameterized call, explicit bootstrap aliases, and shared messages query', async () => {
  const requests: Array<{ method: string; url: string; body?: unknown }> = [];
  const fakeFetch: typeof fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const method = init?.method ?? 'GET';
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
    requests.push({ method, url, body });
    const path = url.replace(/^https?:\/\/[^/]+/, '').split('?')[0] ?? '';
    if (path === '/api/bootstrap') {
      return new Response(JSON.stringify(fixtureFor(method, url, init?.body).body), { status: 200 });
    }
    if (path === '/api/plugins/bootstrap') {
      return new Response(JSON.stringify({ plugins: [], safeMode: true }), { status: 200 });
    }
    if (path === '/api/health') {
      return new Response(JSON.stringify({ ok: true, version: '1', startedAt: 1, uptimeMs: 1, echo: url }), {
        status: 200,
      });
    }
    return new Response(JSON.stringify({ id: 'raw' }), { status: 200 });
  };

  const client = createClient({ baseUrl: 'http://localhost:8788', fetchImpl: fakeFetch });
  const boot = await client.systemBootstrap();
  const pluginBoot = await client.pluginBootstrap({ safeMode: true });
  const legacyBoot = await client.bootstrap();
  const raw = await client.call({
    method: 'GET',
    path: '/api/health',
    query: { probe: 'yes', count: 2 },
  });

  assert.ok(Array.isArray(boot.sessions));
  assert.ok(Array.isArray(legacyBoot.sessions));
  assert.equal(pluginBoot.safeMode, true);
  assert.deepEqual(raw, {
    ok: true,
    version: '1',
    startedAt: 1,
    uptimeMs: 1,
    echo: 'http://localhost:8788/api/health?probe=yes&count=2',
  });
  assert.deepEqual(
    requests.map((request) => `${request.method} ${request.url}`),
    [
      'GET http://localhost:8788/api/bootstrap',
      'GET http://localhost:8788/api/plugins/bootstrap?safeMode=1',
      'GET http://localhost:8788/api/bootstrap',
      'GET http://localhost:8788/api/health?probe=yes&count=2',
    ],
  );

  assert.deepEqual(messagesQuery(), {
    limit: undefined,
    afterSeq: undefined,
    beforeSeq: undefined,
    roles: undefined,
  });
  assert.deepEqual(messagesQuery({ limit: 5, afterSeq: 2, roles: ['user', 'assistant'] }), {
    limit: 5,
    afterSeq: 2,
    beforeSeq: undefined,
    roles: 'user,assistant',
  });
  assert.equal(MESSAGES_SEQ_HEADER, 'x-dirijen-seq');
  assert.equal(MESSAGES_TRUNCATED_HEADER, 'x-dirijen-truncated');
});
