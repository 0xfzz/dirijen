/**
 * Effect lifecycle hardening for the web server: SSE connect/disconnect,
 * file-download finalizers, background persistence, native-search timeouts,
 * and transactional harness install rollback.
 */

import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { FileHandlePort, FileSystem } from '@dirijen/platform/fs';
import { nodeFileSystem } from '@dirijen/platform/fs';
import { createSseResponse, HttpError } from '@dirijen/web-sdk/server';
import { createClientState } from '../src/server/client-state.ts';
import { openFileDownload } from '../src/server/files/files.ts';
import { createManagerInstall } from '../src/server/harnesses/manager/install.ts';
import type { HarnessEntry } from '../src/server/harnesses/manager/shared.ts';
import { LogBuffer } from '../src/server/log-buffer.ts';
import { eventRoutes } from '../src/server/routes/events.ts';
import { createNativeSearchCache, searchNativeSessions } from '../src/server/routes/native-session-search.ts';

const waitFor = async (predicate: () => boolean, label: string): Promise<void> => {
  for (let i = 0; i < 200; i += 1) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  assert.fail(`timed out waiting for ${label}`);
};

test('createSseResponse aborts connect and runs cleanup once when the client disconnects first', async () => {
  let cleanupCalls = 0;
  let connectSignal: AbortSignal | undefined;
  let releaseConnect!: () => void;
  const ac = new AbortController();
  const response = createSseResponse(
    { req: { raw: new Request('http://example.com/sse', { signal: ac.signal }) } } as never,
    async ({ signal }) => {
      connectSignal = signal;
      await new Promise<void>((resolve) => {
        releaseConnect = resolve;
      });
      return () => {
        cleanupCalls += 1;
      };
    },
  );
  await Promise.resolve();
  assert.ok(connectSignal, 'connect ran before disconnect');
  ac.abort();
  assert.equal(connectSignal.aborted, true, 'in-flight connect receives the abort signal');
  releaseConnect();
  await waitFor(() => cleanupCalls === 1, 'cleanup after late connect resolution');
  await response.body?.cancel();
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(cleanupCalls, 1, 'cleanup runs exactly once');
});

test('openFileDownload closes exactly once and reports close failures once', async () => {
  let closeCalls = 0;
  let failClose = false;
  const makeFs = (): FileSystem =>
    ({
      realpath: async (path: string) => path,
      lstat: async () => ({ isSymbolicLink: () => false }),
      open: async () => {
        const handle: FileHandlePort = {
          read: async () => ({ bytesRead: 0 }),
          write: async () => ({ bytesWritten: 0 }),
          writeFile: async () => {},
          stat: async () => ({
            isFile: () => true,
            isDirectory: () => false,
            isSymbolicLink: () => false,
            size: 4,
            mtimeMs: 1,
          }),
          close: async () => {
            closeCalls += 1;
            if (failClose) throw new Error('close failed');
          },
          sync: async () => {},
        };
        return handle;
      },
    }) as unknown as FileSystem;

  const ok = await openFileDownload({ root: '/workspace', path: 'a.txt', attachment: false }, makeFs());
  assert.equal(ok.ok, true);
  if (!ok.ok) return;
  await ok.download.stream.cancel();
  await ok.download.done;
  await ok.download.close();
  assert.equal(closeCalls, 1);

  failClose = true;
  const errors: unknown[] = [];
  const failing = await openFileDownload(
    {
      root: '/workspace',
      path: 'b.txt',
      attachment: false,
      onCleanupError: (error) => errors.push(error),
    },
    makeFs(),
  );
  assert.equal(failing.ok, true);
  if (!failing.ok) return;
  await failing.download.stream.cancel().catch(() => undefined);
  await failing.download.done;
  await failing.download.close().catch(() => undefined);
  assert.equal(closeCalls, 2);
  assert.equal(errors.length, 1);
  assert.match(String(errors[0]), /close failed/);
});

test('client-state coalesces background persistence and flushes it on close', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'web-effect-persist-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const saves: Array<{ meta: Record<string, { unreadTurn?: boolean; seen?: boolean }> }> = [];
  let gate: Promise<void> | null = null;
  let releaseGate: () => void = () => {};
  const store = {
    load: async () => ({ workspaces: [], meta: {} }),
    save: async (snapshot: { meta: Record<string, { unreadTurn?: boolean; seen?: boolean }> }) => {
      saves.push(snapshot);
      if (gate !== null) await gate;
    },
    close: async () => {},
  };
  const clientState = await createClientState(dir, store as never);
  const workspace = await clientState.createWorkspace({ name: 'Main' });
  await clientState.onSessionCreated(
    { id: 's1', adapterId: 'demo', cwd: dir, state: 'idle', updatedAt: 1 } as never,
    workspace.id,
  );
  await clientState.onSessionCreated(
    { id: 's2', adapterId: 'demo', cwd: dir, state: 'idle', updatedAt: 1 } as never,
    workspace.id,
  );
  const before = saves.length;

  gate = new Promise<void>((resolve) => {
    releaseGate = resolve;
  });
  const promptItem = (seq: number, sessionId: string) =>
    ({
      stream: 'runtime',
      seq,
      at: seq,
      sessionId,
      event: { type: 'prompt.submitted', text: 'hello', turnId: `t${seq}` },
    }) as never;
  clientState.decorateStreamItem(promptItem(1, 's1'));
  await waitFor(() => saves.length > before, 'first background save');
  // A second mutation while the save is in flight is coalesced into a later
  // save rather than spawning another detached chain.
  clientState.decorateStreamItem(promptItem(2, 's2'));

  let closed = false;
  const closing = clientState.close().then(() => {
    closed = true;
  });
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(closed, false, 'close waits for pending persistence');
  gate = null;
  releaseGate();
  await closing;
  assert.ok(saves.length >= before + 2, 'coalesced trailing mutation persisted');
  const last = saves.at(-1);
  assert.equal(last?.meta['s1']?.seen, false);
  assert.equal(last?.meta['s1']?.unreadTurn, true);
});

test('native session search times out via Effect, caches [], and handles late rejection', async () => {
  let listCalls = 0;
  const dirijen = {
    adapters: {
      list: async () => [{ id: 'a1', session: { importable: true }, capabilities: { resume: true } }],
      listNative: async () => {
        listCalls += 1;
        return new Promise((_, reject) => {
          setTimeout(() => reject(new Error('late list failure')), 30);
        });
      },
    },
    sessions: { list: async () => [] },
  } as never;
  const cache = createNativeSearchCache(10);
  const first = await searchNativeSessions({ dirijen, cache, q: 'hello', cwd: '/workspace' });
  assert.deepEqual(first, []);
  assert.equal(listCalls, 1);
  const second = await searchNativeSessions({ dirijen, cache, q: 'hello', cwd: '/workspace' });
  assert.deepEqual(second, []);
  assert.equal(listCalls, 1, 'timed-out [] result is cached');
  await new Promise((resolve) => setTimeout(resolve, 50));
});

test('events SSE serializes publish hooks, then stops the pump and closes its iterator on disconnect', async () => {
  let pendingNext: ((result: IteratorResult<unknown>) => void) | null = null;
  let iteratorReturns = 0;
  const iterator: AsyncIterator<unknown> = {
    next: () =>
      new Promise<IteratorResult<unknown>>((resolve) => {
        pendingNext = resolve;
      }),
    return: async () => {
      iteratorReturns += 1;
      const resolve = pendingNext;
      pendingNext = null;
      resolve?.({ done: true, value: undefined });
      return { done: true, value: undefined };
    },
  };
  const hookSeen: number[] = [];
  const handlers = new Map<string, (c: never) => unknown>();
  const app = {
    get(path: string, handler: (c: never) => unknown) {
      handlers.set(path, handler);
    },
  };
  const logBuffer = new LogBuffer();
  eventRoutes.register(
    app as never,
    {
      dirijen: {
        events: {
          subscribe: () => ({ [Symbol.asyncIterator]: () => iterator }),
          history: async () => [],
        },
      },
      clientState: {
        decorateStreamItem: (item: unknown) => item,
        paneEvents: { subscribe: () => () => {} },
      },
      logBuffer,
      hooks: {
        has: () => true,
        run: async (_name: string, payload: { item: { seq: number } }) => {
          hookSeen.push(payload.item.seq);
          await new Promise((resolve) => setTimeout(resolve, payload.item.seq === 1 ? 15 : 0));
          return { item: payload.item };
        },
      },
    } as never,
  );

  const handler = handlers.get('/api/events');
  assert.ok(handler);
  const ac = new AbortController();
  const request = new Request('http://example.com/api/events?backfill=0', { signal: ac.signal });
  const fakeContext = {
    req: {
      raw: request,
      query: (key: string) => (key === 'backfill' ? '0' : undefined),
      header: () => undefined,
    },
  };
  const response = (await handler(fakeContext as never)) as Response;
  assert.equal(response.status, 200);
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  let collected = '';
  await waitFor(() => pendingNext !== null, 'broadcaster iterator next()');

  const push = async (seq: number): Promise<void> => {
    await waitFor(() => pendingNext !== null, `iterator request for seq ${seq}`);
    const resolve = pendingNext;
    pendingNext = null;
    resolve?.({
      done: false,
      value: { stream: 'runtime', seq, at: seq, sessionId: null, event: { type: 'delta', text: `t${seq}` } },
    });
  };
  await push(1);
  await push(2);
  for (let i = 0; i < 100 && !(collected.includes('"seq":1') && collected.includes('"seq":2')); i += 1) {
    const next = await reader.read();
    if (next.done) break;
    collected += decoder.decode(next.value, { stream: true });
  }
  assert.ok(collected.includes('"seq":1'));
  assert.ok(collected.includes('"seq":2'));
  assert.ok(collected.indexOf('"seq":1') < collected.indexOf('"seq":2'));
  assert.deepEqual(hookSeen, [1, 2]);

  await reader.cancel();
  await waitFor(() => iteratorReturns === 1, 'broadcaster iterator close');
  assert.equal(ac.signal.aborted, false);
  assert.equal(
    logBuffer.list().some((entry) => entry.level === 'warn'),
    false,
  );
});

test('harness install restores the previous activation when unload fails and logs cleanup errors', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'web-install-rollback-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const entryModule = join(dir, 'h1.mjs');
  await writeFile(entryModule, `export default { id: 'h1', name: 'H1', run: async function* () {} };\n`);
  const logs: Array<{ level: string; message: string }> = [];
  let instantiateCalls = 0;
  const restoredAdapter = { id: 'h1', run: async function* () {} } as unknown as HarnessEntry['adapter'];
  const existing = {
    id: 'h1',
    discovered: undefined,
    iconUrls: {},
    manifest: null,
    version: '1.0.0',
    sourcePath: entryModule,
    source: 'user',
    record: {
      id: 'h1',
      enabled: true,
      priority: 0,
      settings: {},
      packageSpec: null,
      lastError: null,
      updatedAt: 1,
    },
    probe: null,
    error: null,
    provided: undefined,
    adapter: restoredAdapter,
  } as unknown as HarnessEntry;
  const entries = new Map<string, HarnessEntry>([['h1', existing]]);
  const { installDiscovered } = createManagerInstall({
    options: { cwd: dir, logBuffer: new LogBuffer() } as never,
    fs: nodeFileSystem,
    storage: {
      targetFor: () => null,
      exists: async () => false,
      installDirectory: async () => {},
      installModule: async () => {},
      uninstall: async () => false,
    },
    store: {
      load: () => undefined,
      all: () => [],
      save: () => {},
      remove: () => {},
    },
    entries,
    adapters: {
      get: async () => ({ id: 'h1' }),
      unregister: async () => {
        throw new Error('unregister cleanup failed');
      },
    } as never,
    cancelHookError: (reason) => new HttpError(400, 'INVALID_BODY', reason),
    log: (level, message) => {
      logs.push({ level, message });
    },
    persist: () => {},
    snapshotOf: async () => ({}) as never,
    instantiateAndSwap: async (entry) => {
      instantiateCalls += 1;
      entry.adapter = restoredAdapter;
      return true;
    },
    unload: async (entry) => {
      entry.adapter = restoredAdapter;
      throw new Error('unload boom');
    },
    upsertDiscovered: async () => existing,
  });
  await assert.rejects(
    () =>
      installDiscovered(
        {
          id: 'h1',
          root: dir,
          source: 'user',
          manifest: null,
          entryPath: entryModule,
          version: '1.0.0',
        },
        { source: dir, overwrite: true },
        {},
      ),
    /unload boom/,
  );
  assert.equal(entries.get('h1'), existing);
  assert.equal(existing.adapter, restoredAdapter);
  assert.equal(instantiateCalls, 1);
  assert.ok(logs.some((entry) => entry.message.includes('failed to unregister replacement harness')));
});
