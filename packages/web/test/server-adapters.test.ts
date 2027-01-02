/**
 * Unit tests for Phase 2 server adapter boundaries & plugin extensibility:
 *   - `fs-safety.ts` (`isPathInside`, `splitSafeSubpath`, `readBoundedFile`)
 *   - `git-runner.ts` (`createCliGitRunner` error & truncate modes)
 *   - `state/store.ts` (`createSqliteStateStore` atomic queue & round-trip)
 *   - `harness-registry.ts` (`resolveHarnessProviders` plugin composition)
 *   - `wire.ts` (`createWireApp` custom `extraModules` mount)
 */

import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import type { Dirijen } from '@dirijen/protocol';
import { createClientState } from '../src/server/client-state.ts';
import { contentDispositionFilename } from '../src/server/files/content-disposition.ts';
import { isPathInside, readBoundedFile, splitSafeSubpath } from '../src/server/files/fs-safety.ts';
import { createCliGitRunner } from '../src/server/git/git-runner.ts';
import { resolveHarnessProviders } from '../src/server/harness-registry.ts';
import { createSqliteStateStore } from '../src/server/state/store.ts';
import { createWireApp, type WireModule } from '../src/server/wire.ts';

const execFileAsync = promisify(execFile);

test('fs-safety validates containment, subpaths, symlinks, and bounded reads', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-fs-safety-'));
  const outside = join(tmpdir(), `dirijen-outside-${Date.now()}.txt`);
  t.after(async () => {
    await rm(dir, { recursive: true, force: true });
    await rm(outside, { force: true });
  });

  assert.equal(isPathInside('/tmp/root', '/tmp/root'), true);
  assert.equal(isPathInside('/tmp/root', '/tmp/root/a/b'), true);
  assert.equal(isPathInside('/tmp/root', '/tmp/root-other'), false);
  assert.equal(isPathInside('/', '/etc/passwd'), true);
  assert.equal(isPathInside('/workspace', '/'), false);

  const unicodeName = contentDispositionFilename('文档.txt', 'download');
  assert.equal(unicodeName, '_.txt');
  assert.doesNotThrow(() => new Headers({ 'content-disposition': `attachment; filename="${unicodeName}"` }));

  assert.deepEqual(splitSafeSubpath('src/app.ts'), ['src', 'app.ts']);
  assert.equal(splitSafeSubpath('../etc/passwd'), null);
  assert.equal(splitSafeSubpath('foo\\bar'), null);
  assert.equal(splitSafeSubpath('.git/config', { forbidSegments: new Set(['.git']) }), null);

  const file = join(dir, 'sample.txt');
  await writeFile(file, 'abcdefghij', 'utf8');
  await writeFile(outside, 'secret', 'utf8');
  await symlink(outside, join(dir, 'link.txt'));

  const bounded = await readBoundedFile(file, 4, { probeOverflow: true });
  assert.equal(bounded.ok, true);
  if (bounded.ok) {
    assert.equal(bounded.size, 10);
    assert.equal(bounded.buffer.toString('utf8'), 'abcde');
  }

  const sym = await readBoundedFile(join(dir, 'link.txt'), 100);
  assert.equal(sym.ok, false);
  if (!sym.ok) assert.equal(sym.code, 'symlink');

  if (process.platform !== 'win32') {
    const fifo = join(dir, 'pipe.fifo');
    await execFileAsync('mkfifo', [fifo]);
    const fifoResult = await readBoundedFile(fifo, 16);
    assert.equal(fifoResult.ok, false);
    if (!fifoResult.ok) assert.equal(fifoResult.code, 'not_file');
  }
});

test('git-runner supports bounded output erroring and truncation modes', async (t) => {
  const repo = await mkdtemp(join(tmpdir(), 'dirijen-git-runner-'));
  t.after(() => rm(repo, { recursive: true, force: true }));

  await execFileAsync('git', ['init', repo]);
  await execFileAsync('git', ['-C', repo, 'config', 'user.email', 'test@example.com']);
  await execFileAsync('git', ['-C', repo, 'config', 'user.name', 'Test User']);
  await writeFile(join(repo, 'big.txt'), '0123456789'.repeat(20), 'utf8');
  await execFileAsync('git', ['-C', repo, 'add', 'big.txt']);
  await execFileAsync('git', ['-C', repo, 'commit', '-m', 'add big']);

  const runner = createCliGitRunner({ timeoutMs: 4000, maxBytes: 1024 });

  const capped = await runner.exec(repo, ['show', 'HEAD:big.txt'], { maxBytes: 32, overflow: 'error' });
  assert.equal(capped.ok, false);
  if (!capped.ok) assert.equal(capped.code, 'cap');

  const truncated = await runner.exec(repo, ['show', 'HEAD:big.txt'], { maxBytes: 32, overflow: 'truncate' });
  assert.equal(truncated.ok, true);
  if (truncated.ok) {
    assert.equal(truncated.truncated, true);
    assert.ok(Buffer.byteLength(truncated.stdout) > 32);
  }
});

test('SqliteStateStore persists and reloads workspaces and session metadata atomically', async (t) => {
  const stateDir = await mkdtemp(join(tmpdir(), 'dirijen-store-'));
  t.after(() => rm(stateDir, { recursive: true, force: true }));

  const store = createSqliteStateStore(stateDir);
  const initial = await store.load();
  assert.deepEqual(initial, { workspaces: [], meta: {} });

  await Promise.all([
    store.save({
      workspaces: [{ id: 'ws_1', name: 'Alpha', createdAt: 100 }],
      meta: { s1: { workspaceId: 'ws_1', seen: false } },
    }),
    store.save({
      workspaces: [{ id: 'ws_1', name: 'Beta', createdAt: 100 }],
      meta: { s1: { workspaceId: 'ws_1', seen: true } },
    }),
  ]);
  await store.close?.();

  const reloadedStore = createSqliteStateStore(stateDir);
  const reloaded = await reloadedStore.load();
  assert.deepEqual(reloaded.workspaces, [{ id: 'ws_1', name: 'Beta', createdAt: 100 }]);
  assert.deepEqual(reloaded.meta, { s1: { workspaceId: 'ws_1', seen: true, unreadTurn: false } });
  await reloadedStore.close?.();
});

test('HarnessProvider registry and extraModules plugin seam compose cleanly', async () => {
  const bundle = await resolveHarnessProviders([
    {
      id: 'sync-empty',
      createAdapters: () => [],
    },
    {
      id: 'async-empty',
      createAdapterSpecs: async () => [],
    },
  ]);
  assert.deepEqual(bundle, { adapters: [], adapterSpecs: [] });

  const clientState = await createClientState();
  const stubDirijen = {
    events: {
      subscribe: async function* () {},
    },
  } as unknown as Dirijen;

  const pluginModule: WireModule = {
    name: 'custom-plugin',
    register(app) {
      app.get('/api/plugin/ping', (c) => c.json({ plugin: 'ok' }));
    },
  };

  const { app, dispose } = createWireApp({
    dirijen: stubDirijen,
    clientState,
    version: '0.1.0',
    extraModules: [pluginModule],
  });
  try {
    const res = await app.request('/api/plugin/ping');
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { plugin: 'ok' });
  } finally {
    await dispose();
    await clientState.close();
  }
});
