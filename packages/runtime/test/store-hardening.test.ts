import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createCtx } from '@dirijen/platform';
import type { Session } from '@dirijen/protocol';
import { createCoalescedSessionWriter } from '../src/store/coalesce.ts';
import { createStore, type Store } from '../src/store.ts';
import { session } from './session-fixture.ts';

test('a corrupt store open releases its owned lock and permits a clean retry', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'runtime-store-open-cleanup-'));
  const ctx = createCtx({ quiet: true });
  const stores: Store[] = [];
  t.after(async () => {
    const releases = await Promise.allSettled(stores.map((store) => store.close()));
    await rm(dir, { recursive: true, force: true });
    assert.ok(releases.every((release) => release.status === 'fulfilled'));
  });
  await writeFile(join(dir, 'dirijen.db'), 'not-a-sqlite-database');
  const corrupt = createStore(ctx, { dir });
  stores.push(corrupt);
  await assert.rejects(() => corrupt.load());

  await rm(join(dir, 'dirijen.db'));
  const recovered = createStore(ctx, { dir });
  stores.push(recovered);
  await recovered.load();
  await recovered.close();
});

test('a touch queued before load persists once the store has loaded', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'runtime-store-before-load-'));
  const ctx = createCtx({ quiet: true });
  const store = createStore(ctx, { dir });
  t.after(async () => {
    try {
      await store.close();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
  store.touchSession(session('before-load', 1));
  await store.load();
  await store.flush();
  const readOnly = createStore(ctx, { dir, readOnly: true });
  try {
    await readOnly.load();
    assert.equal(readOnly.getSession('s1')?.title, 'before-load');
  } finally {
    await readOnly.close();
  }
});

test('a failed coalesced write retains the current dirty session', () => {
  const dirty = new Map<string, Session>();
  const current = session('current', 1);
  dirty.set(current.id, current);
  const writer = createCoalescedSessionWriter({
    ctx: createCtx({ quiet: true }),
    dirtySessions: dirty,
    readOnly: false,
    isClosed: () => false,
    writeDirty: () => {
      throw new Error('synthetic write failure');
    },
  });

  assert.throws(() => writer.flush(), /synthetic write failure/);
  assert.equal(dirty.get(current.id), current);
});

test('coalesced retries are bounded and preserve newer session versions', async () => {
  const dirty = new Map<string, Session>([['s1', session('initial', 1)]]);
  const retries: (() => void)[] = [];
  const delays: number[] = [];
  const snapshots: Session[][] = [];
  let failures = 2;
  const writer = createCoalescedSessionWriter({
    ctx: createCtx({ quiet: true }),
    dirtySessions: dirty,
    readOnly: false,
    isClosed: () => false,
    maxRetries: 2,
    retryDelayMs: (attempt) => attempt * 25,
    scheduleRetry: (retry, delay) => {
      retries.push(retry);
      delays.push(delay);
    },
    writeDirty: (batch) => {
      snapshots.push([...batch]);
      if (failures > 0) {
        failures -= 1;
        throw new Error('transient write failure');
      }
    },
  });

  writer.schedule();
  await Promise.resolve();
  assert.deepEqual(delays, [25]);
  const newer = session('newer', 2);
  dirty.set('s1', newer);
  retries.shift()?.();
  assert.deepEqual(delays, [25, 50]);
  assert.equal(dirty.get('s1'), newer);
  retries.shift()?.();
  assert.equal(dirty.size, 0);
  assert.equal(snapshots[0]?.[0]?.title, 'initial');
  assert.equal(snapshots[1]?.[0]?.title, 'newer');
  assert.equal(retries.length, 0);
});

test('terminal write failures preserve pending intent and do not schedule forever', async () => {
  const dirty = new Map<string, Session>([['s1', session('retained', 1)]]);
  const retries: (() => void)[] = [];
  const writer = createCoalescedSessionWriter({
    ctx: createCtx({ quiet: true }),
    dirtySessions: dirty,
    readOnly: false,
    isClosed: () => false,
    maxRetries: 1,
    scheduleRetry: (retry) => retries.push(retry),
    writeDirty: () => {
      throw new Error('permanent write failure');
    },
  });
  writer.schedule();
  await Promise.resolve();
  assert.equal(retries.length, 1);
  retries.shift()?.();
  assert.equal(retries.length, 0);
  assert.equal(dirty.get('s1')?.title, 'retained');
  assert.throws(() => writer.flush(), /permanent write failure/);
  assert.equal(dirty.size, 1);
});
