/**
 * Unit coverage for the web-server caches: metadata TTL/coalescing, the
 * workspace file-index (mtime invalidation + stale-while-revalidate), and
 * git-panel in-flight coalescing behind a fake runner.
 */

import assert from 'node:assert/strict';
import { mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { MetadataCache, TtlCoalescingCache } from '../src/server/caches.ts';
import { listWorkspaceFiles } from '../src/server/files/workspace-fs.ts';
import { createGitPanelReader } from '../src/server/git/git-panel.ts';
import type { GitExecResult, GitRunner } from '../src/server/git/git-runner.ts';

test('MetadataCache coalesces concurrent loads and expires after its TTL', async () => {
  let now = 1_000;
  const cache = new MetadataCache({ ttlMs: 100, now: () => now });
  let loads = 0;
  let release: ((value: { commands: never[]; mcpServers: never[] }) => void) | undefined;
  const loader = (): Promise<{ commands: never[]; mcpServers: never[] }> => {
    loads += 1;
    return new Promise((resolvePromise) => {
      release = resolvePromise;
    });
  };
  const key = MetadataCache.keyFor('adapter-example', '/workspace/repo');
  const first = cache.getOrLoad(key, loader);
  const second = cache.getOrLoad(key, loader);
  assert.equal(loads, 1);
  release?.({ commands: [], mcpServers: [] });
  assert.deepEqual(await first, { commands: [], mcpServers: [], at: 1_000 });
  assert.deepEqual(await second, { commands: [], mcpServers: [], at: 1_000 });

  now += 50;
  await cache.getOrLoad(key, loader);
  assert.equal(loads, 1, 'fresh entry is served without reloading');

  now += 100;
  const third = cache.getOrLoad(key, async () => {
    loads += 1;
    return { commands: [], mcpServers: [] };
  });
  assert.equal((await third).at, now);
  assert.equal(loads, 2, 'expired entry reloads');
});

test('MetadataCache never caches a failed load and invalidates per adapter', async () => {
  const cache = new MetadataCache({ ttlMs: 60_000 });
  let attempts = 0;
  const failing = async (): Promise<{ commands: never[]; mcpServers: never[] }> => {
    attempts += 1;
    throw new Error('adapter scan failed');
  };
  const key = MetadataCache.keyFor('adapter-example', '/workspace/repo');
  await assert.rejects(cache.getOrLoad(key, failing));
  await assert.rejects(cache.getOrLoad(key, failing));
  assert.equal(attempts, 2, 'failures retry instead of sticking for the TTL');

  cache.set(key, { commands: [], mcpServers: [] });
  cache.set(MetadataCache.keyFor('adapter-example', '/workspace/other'), {
    commands: [],
    mcpServers: [],
  });
  cache.set(MetadataCache.keyFor('adapter-other', '/workspace/repo'), {
    commands: [],
    mcpServers: [],
  });
  cache.invalidateAdapter('adapter-example');
  assert.equal(cache.peek(key), undefined);
  assert.equal(cache.peek(MetadataCache.keyFor('adapter-example', '/workspace/other')), undefined);
  assert.ok(cache.peek(MetadataCache.keyFor('adapter-other', '/workspace/repo')));
});

test('TtlCoalescingCache evicts least-recently-used entries beyond its bound', async () => {
  const cache = new TtlCoalescingCache<string>({ ttlMs: 60_000, maxEntries: 2 });
  await cache.getOrLoad('a', async () => 'A');
  await cache.getOrLoad('b', async () => 'B');
  assert.equal(cache.peek('a'), 'A', 'peek refreshes recency');
  await cache.getOrLoad('c', async () => 'C');
  assert.equal(cache.peek('b'), undefined, 'least-recently-used entry evicted');
  assert.equal(cache.peek('a'), 'A');
  assert.equal(cache.peek('c'), 'C');
});

test('workspace file index serves stale after a root mtime change, then refreshes', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dirijen-file-index-'));
  t.after(async () => {
    await rm(root, { recursive: true, force: true });
  });
  await writeFile(join(root, 'alpha.txt'), 'alpha\n', 'utf8');

  const first = await listWorkspaceFiles({ cwd: root, query: '', limit: 50 });
  assert.ok(first.files.some((file) => file.relPath === 'alpha.txt'));
  assert.ok(!first.files.some((file) => file.relPath === 'beta.txt'));

  await writeFile(join(root, 'beta.txt'), 'beta\n', 'utf8');
  // Bump the root mtime deterministically so the signature check cannot tie.
  const bumped = new Date(Date.now() + 60_000);
  await utimes(root, bumped, bumped);

  const stale = await listWorkspaceFiles({ cwd: root, query: '', limit: 50 });
  assert.ok(
    !stale.files.some((file) => file.relPath === 'beta.txt'),
    'the stale-triggering call may still serve the old list',
  );

  // The background refresh lands shortly after; polls coalesce onto it.
  const deadline = Date.now() + 5_000;
  let refreshed = false;
  while (Date.now() < deadline) {
    const next = await listWorkspaceFiles({ cwd: root, query: '', limit: 50 });
    if (next.files.some((file) => file.relPath === 'beta.txt')) {
      refreshed = true;
      break;
    }
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 25));
  }
  assert.ok(refreshed, 'background refresh picked up the new file');
});

function historyRunner(result: GitExecResult): { runner: GitRunner; calls: () => number } {
  let calls = 0;
  const runner: GitRunner = {
    async exec() {
      calls += 1;
      // One commit record in `git log -z --format=...` shape.
      await new Promise((resolvePromise) => setTimeout(resolvePromise, 5));
      return result;
    },
  };
  return { runner, calls: () => calls };
}

const OK_HISTORY: GitExecResult = {
  ok: true,
  exitCode: 0,
  stdout: `${'a'.repeat(40)}\x00${'a'.repeat(7)}\x002026-01-01T00:00:00Z\x00Example\x00Subject\x00`,
  stderr: '',
  truncated: false,
};

test('git history reader coalesces concurrent calls, caches within the TTL, and invalidates explicitly', async () => {
  const { runner, calls } = historyRunner(OK_HISTORY);
  let now = 0;
  const reader = createGitPanelReader({ runner, now: () => now });
  const [one, two] = await Promise.all([
    reader.history('/workspace/repo-a'),
    reader.history('/workspace/repo-a'),
  ]);
  assert.equal(one.state, 'ok');
  assert.deepEqual(two, one);
  assert.equal(calls(), 1, 'concurrent identical reads share one git spawn');

  await reader.history('/workspace/repo-a');
  assert.equal(calls(), 1, 'repeat read within 1s is served from cache');

  await reader.history('/workspace/repo-b');
  assert.equal(calls(), 2, 'a different root is a different key');

  reader.invalidateRoot('/workspace/repo-a');
  await reader.history('/workspace/repo-a');
  assert.equal(calls(), 3, 'root invalidation forces a fresh spawn for that root');

  await reader.history('/workspace/repo-b');
  assert.equal(calls(), 3, 'invalidating one root keeps other roots cached');

  reader.clear();
  await reader.history('/workspace/repo-a');
  assert.equal(calls(), 4, 'clearing the cache forces a fresh spawn');

  now = 1_000;
  await reader.history('/workspace/repo-a');
  assert.equal(calls(), 5, 'expired entries reload after the TTL');
});

test('git history does not cache error outcomes', async () => {
  const failure: GitExecResult = {
    ok: true,
    exitCode: 128,
    stdout: '',
    stderr: 'fatal: not a git repository (or any of the parent directories): .git',
    truncated: false,
  };
  const { runner, calls } = historyRunner(failure);
  const reader = createGitPanelReader({ runner, now: () => 0 });
  const first = await reader.history('/workspace/not-a-repo');
  const second = await reader.history('/workspace/not-a-repo');
  assert.equal(first.state, 'error');
  assert.equal(second.state, 'error');
  assert.equal(calls(), 2, 'errors retry instead of sticking for the TTL');
});

test('git history readers are isolated per instance (no module-global cache)', async () => {
  const a = historyRunner(OK_HISTORY);
  const b = historyRunner(OK_HISTORY);
  const readerA = createGitPanelReader({ runner: a.runner, now: () => 0 });
  const readerB = createGitPanelReader({ runner: b.runner, now: () => 0 });
  await Promise.all([readerA.history('/workspace/repo-a'), readerB.history('/workspace/repo-a')]);
  assert.equal(a.calls(), 1);
  assert.equal(b.calls(), 1);
  readerA.clear();
  await readerA.history('/workspace/repo-a');
  assert.equal(a.calls(), 2);
  await readerB.history('/workspace/repo-a');
  assert.equal(b.calls(), 1, 'clearing one host reader does not affect another');
});
