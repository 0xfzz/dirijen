/**
 * Store durability: owner-only permissions, atomic snapshots, one runtime per
 * stateDir, stale-lock takeover, and a bounded log however large it grows.
 */

import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createDirijen } from '@dirijen/core';
import type { StreamItem } from '../src/contract/events.ts';
import { createCtx } from '../src/core/ctx.ts';
import { StateLockedError } from '../src/core/errors.ts';
import { createStore } from '../src/core/store.ts';

const tmp = () => mkdtemp(join(tmpdir(), 'dirijen-store-'));
const mode = async (p: string) => (await stat(p)).mode & 0o777;

test('S1 — state files are owner-only (0600) and the dir is 0700', {
  skip: process.platform === 'win32',
}, async () => {
  const dir = await tmp();
  const state = join(dir, 'state');
  const d = await createDirijen({ adapters: [], stateDir: state });
  await d.close();
  assert.equal(await mode(state), 0o700);
  for (const name of await readdir(state)) {
    assert.equal(await mode(join(state, name)), 0o600, `${name} must be 0600`);
  }
  await rm(dir, { recursive: true, force: true });
});

test('S2 — snapshots are written atomically (no temp files left behind)', async () => {
  const dir = await tmp();
  const ctx = createCtx({ quiet: true });
  await ctx.fs.write(join(dir, 'a.json'), '{"v":1}');
  await ctx.fs.write(join(dir, 'a.json'), '{"v":2}');
  assert.equal(await readFile(join(dir, 'a.json'), 'utf8'), '{"v":2}');
  assert.deepEqual(
    (await readdir(dir)).filter((f) => f.endsWith('.tmp')),
    [],
  );
  await rm(dir, { recursive: true, force: true });
});

test('S3 — a second runtime on the same stateDir is refused with STATE_LOCKED', async () => {
  const dir = await tmp();
  const first = await createDirijen({ adapters: [], stateDir: dir });
  try {
    await assert.rejects(createDirijen({ adapters: [], stateDir: dir }), (e: unknown) => {
      assert.ok(e instanceof StateLockedError);
      assert.equal((e as StateLockedError).code, 'STATE_LOCKED');
      return true;
    });
  } finally {
    await first.close();
  }
  // Released on close: a new runtime may now take it.
  const again = await createDirijen({ adapters: [], stateDir: dir });
  await again.close();
  await rm(dir, { recursive: true, force: true });
});

test('S4 — a lock left by a dead process is taken over', async () => {
  const dir = await tmp();
  // PID 2^22+ is above Linux's pid_max default; no such process exists.
  await writeFile(join(dir, 'dirijen.lock'), JSON.stringify({ pid: 4_194_999, at: 0 }));
  const d = await createDirijen({ adapters: [], stateDir: dir });
  await d.close();
  await rm(dir, { recursive: true, force: true });
});

test('S5 — the log is streamed, retained to a bound, and compacted when oversized', async () => {
  const dir = await tmp();
  const item = (seq: number): StreamItem => ({
    stream: 'agent',
    seq,
    at: seq,
    sessionId: 'ses_1',
    adapterId: 'x',
    parentSessionId: null,
    event: { type: 'text.delta', text: `line ${seq} ${'x'.repeat(100)}` },
  });
  const lines = `${Array.from({ length: 5000 }, (_, i) => JSON.stringify(item(i + 1))).join('\n')}\n`;
  // plus a torn final line, as after a crash
  await writeFile(join(dir, 'events.ndjson'), `${lines}{"stream":"ag`);

  const ctx = createCtx({ quiet: true });
  const store = createStore(ctx, { dir, retain: 100, maxLogBytes: 64 * 1024 });
  await store.load();
  const log = await store.readLog();
  assert.equal(log.length, 100, 'only the newest `retain` items are held');
  assert.equal(log[0]!.seq, 4901);
  assert.equal(log.at(-1)!.seq, 5000);
  assert.ok((await stat(join(dir, 'events.ndjson'))).size < 64 * 1024, 'compacted on disk');
  await store.close();
  await rm(dir, { recursive: true, force: true });
});
