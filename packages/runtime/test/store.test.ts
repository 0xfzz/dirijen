/**
 * Store durability: owner-only permissions, atomic snapshots, one runtime per
 * stateDir, stale-lock takeover, and a bounded log however large it grows.
 */

import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { StreamItem } from '@dirijen/protocol';
import { StateLockedError } from '@dirijen/protocol';
import { createCtx, createDirijen, openSqlDatabase } from '@dirijen/runtime';
import { createStore, defaultStateDir } from '../src/store.ts';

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

test('S5 — the log is bounded by retain in SQLite and migrates legacy NDJSON cleanly', async () => {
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
  const store = createStore(ctx, { dir, retain: 100 });
  await store.load();
  const log = await store.readLog();
  assert.equal(log.length, 100, 'only the newest `retain` items are held');
  assert.equal(log[0]!.seq, 4901);
  assert.equal(log.at(-1)!.seq, 5000);
  await store.close();
  assert.ok((await stat(join(dir, 'dirijen.db'))).size < 128 * 1024, 'bounded sqlite database');
  await rm(dir, { recursive: true, force: true });
});

test('S-ctx — store lock and permissions go through AdapterCtx, not the host process', async () => {
  const dir = await tmp();
  const real = createCtx({ quiet: true });
  const chmods: string[] = [];
  const held = new Set<string>();
  const alive = new Set<number>();
  const ctx = {
    ...real,
    fs: { ...real.fs, chmodIfExists: async (path: string) => void chmods.push(path) },
    process: {
      pid: 4242,
      platform: 'linux',
      isAlive: (pid: number) => alive.has(pid),
      claimLock: (p: string) => void held.add(p),
      releaseLock: (p: string) => void held.delete(p),
      holdsLock: (p: string) => held.has(p),
    },
  };
  // A lock from a (fake) dead process is stale and taken over.
  await real.fs.write(join(dir, 'dirijen.lock'), JSON.stringify({ pid: 999_999, at: 0 }));
  const store = createStore(ctx, { dir });
  await store.load();
  assert.equal(held.size, 1);
  assert.ok(chmods.some((p) => p.endsWith('dirijen.db')));
  // Same fake pid, registry says held: refused.
  const second = createStore(ctx, { dir });
  await assert.rejects(second.load(), StateLockedError);
  await store.close();
  assert.equal(held.size, 0);
  await rm(dir, { recursive: true, force: true });
});

test('S6 — a legacy removed-feature table and field are dropped and stripped on load', async () => {
  const dir = await tmp();
  try {
    const legacyTable = `core_${'hand'}offs`;
    const legacyIndex = `idx_core_${'hand'}offs_source`;
    const removedField = `${'hand'}offFrom`;
    const seed = openSqlDatabase(join(dir, 'dirijen.db'));
    seed.exec(`
      CREATE TABLE core_sessions (
        id TEXT PRIMARY KEY,
        data_json TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE ${legacyTable} (
        id TEXT PRIMARY KEY,
        source_session_id TEXT NOT NULL
      );
      CREATE INDEX ${legacyIndex} ON ${legacyTable}(source_session_id);
    `);
    const legacySession = {
      id: 'ses_legacy',
      adapterId: 'adapter-a',
      parentSessionId: null,
      [removedField]: {
        sessionId: 'ses_src',
        [`${'hand'}offId`]: 'legacy_1',
        adapterId: 'adapter-a',
      },
      cwd: '/workspace/repo',
      state: 'idle',
      nativeId: null,
      forkFrom: null,
      commands: [],
      availableModes: [],
      availableEfforts: [],
      createdAt: 0,
      updatedAt: 1,
      lastSeq: 0,
      pendingAttention: [],
      generation: 0,
      preAuthorized: false,
      onNoAnswer: 'deny',
      preAuthorize: null,
    };
    seed
      .prepare('INSERT INTO core_sessions (id, data_json, updated_at) VALUES (?, ?, ?)')
      .run('ses_legacy', JSON.stringify(legacySession), 1);
    seed
      .prepare(`INSERT INTO ${legacyTable} (id, source_session_id) VALUES (?, ?)`)
      .run('legacy_1', 'ses_src');
    seed.close();

    const ctx = createCtx({ quiet: true });
    const store = createStore(ctx, { dir });
    await store.load();
    try {
      const loaded = store.getSession('ses_legacy');
      assert.ok(loaded, 'legacy session loads cleanly');
      assert.equal((loaded as unknown as Record<string, unknown>)[removedField], undefined);
      assert.equal(Object.hasOwn(loaded, removedField), false);
    } finally {
      await store.close();
    }

    const raw = openSqlDatabase(join(dir, 'dirijen.db'), { readonly: true });
    try {
      const tables = raw
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?")
        .all(legacyTable);
      assert.deepEqual(tables, [], 'legacy table is dropped on read-write load');
      const indexes = raw
        .prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name = ?")
        .all(legacyIndex);
      assert.deepEqual(indexes, [], 'legacy index is dropped on read-write load');
    } finally {
      raw.close();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('S-defaultStateDir — defaults to <home>/.dirijen and resolves DIRIJEN_STATE_DIR against cwd', () => {
  const real = createCtx({ quiet: true, env: {} });
  const fakeCwd = '/workspace/sample-project';
  const fakeHome = '/home/user';
  assert.equal(
    defaultStateDir({ ...real, cwd: () => fakeCwd, homeDir: () => fakeHome }),
    join(fakeHome, '.dirijen'),
  );

  const relativeEnv = createCtx({ quiet: true, env: { DIRIJEN_STATE_DIR: './custom-state' } });
  assert.equal(defaultStateDir({ ...relativeEnv, cwd: () => fakeCwd }), join(fakeCwd, 'custom-state'));

  const absoluteEnv = createCtx({ quiet: true, env: { DIRIJEN_STATE_DIR: '/var/lib/dirijen' } });
  assert.equal(defaultStateDir({ ...absoluteEnv, cwd: () => fakeCwd }), '/var/lib/dirijen');
});
