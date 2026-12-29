import assert from 'node:assert/strict';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  applyStateDatabasePragmas,
  openStateDatabase,
  type StateDatabaseFs,
  secureStateDatabasePermissions,
} from '../src/index.ts';
import type { SqlDatabase, SqlDriver, SqlRunResult } from '../src/sql.ts';

async function withTempDir(fn: (dir: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-state-db-'));
  try {
    await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function makeFakeDb(events: string[]): SqlDatabase {
  const result: SqlRunResult = { changes: 1, lastInsertRowid: 1 };
  return {
    prepare(sql) {
      events.push(`prepare:${sql}`);
      return {
        get: () => undefined,
        all: () => [],
        run: () => result,
      };
    },
    exec(sql) {
      events.push(`exec:${sql}`);
    },
    close() {
      events.push('close');
    },
  };
}

function makeFakeFs(existing: Set<string>): StateDatabaseFs & {
  readonly mkdirs: string[];
  readonly chmods: string[];
  readonly asyncChmods: string[];
  chmodIfExists(path: string, mode: number): Promise<void>;
} {
  const mkdirs: string[] = [];
  const chmods: string[] = [];
  const asyncChmods: string[] = [];
  return {
    mkdirs,
    chmods,
    asyncChmods,
    existsSync: (path) => existing.has(path),
    chmodSync: (path, mode) => {
      chmods.push(`${path}:${mode.toString(8)}`);
    },
    mkdirSync: (path, options) => {
      mkdirs.push(`${path}:${JSON.stringify(options)}`);
      return undefined;
    },
    chmodIfExists: async (path, mode) => {
      asyncChmods.push(`${path}:${mode.toString(8)}`);
    },
  };
}

test('openStateDatabase bootstraps pragmas/schema/permissions and checkpoints on close', async () => {
  await withTempDir(async (dir) => {
    const dbPath = join(dir, 'nested', 'state', 'dirijen.db');
    const handle = openStateDatabase({
      path: dbPath,
      schemaSql: 'CREATE TABLE IF NOT EXISTS items (id TEXT PRIMARY KEY);',
      steps: [
        { kind: 'column', table: 'items', column: 'title', definition: 'TEXT' },
        { kind: 'sql', sql: 'CREATE INDEX IF NOT EXISTS idx_items_title ON items(title);' },
      ],
      pragmas: { pageSize: 8192 },
    });
    try {
      assert.equal(handle.owned, true);
      assert.equal(handle.readonly, false);
      assert.equal(handle.path, dbPath);
      const journal = handle.db.prepare('PRAGMA journal_mode').get() as { journal_mode?: string };
      assert.equal(journal.journal_mode?.toLowerCase(), 'wal');
      const foreignKeys = handle.db.prepare('PRAGMA foreign_keys').get() as { foreign_keys?: number };
      assert.equal(foreignKeys.foreign_keys, 1);
      const busyTimeout = handle.db.prepare('PRAGMA busy_timeout').get() as { timeout?: number };
      assert.equal(busyTimeout.timeout, 5000);
      const columns = handle.db.prepare('PRAGMA table_info(items)').all() as Array<{ name: string }>;
      assert.deepEqual(
        columns.map((column) => column.name),
        ['id', 'title'],
      );
      handle.db.prepare('INSERT INTO items (id, title) VALUES (?, ?)').run('a', 'first');
      if (process.platform !== 'win32') {
        assert.equal((await stat(dbPath)).mode & 0o777, 0o600);
        const walStat = await stat(`${dbPath}-wal`).catch(() => undefined);
        if (walStat !== undefined) assert.equal(walStat.mode & 0o777, 0o600);
      }
    } finally {
      handle.close();
    }
    assert.equal(handle.closed, true);
    handle.close();
  });
});

test('openStateDatabase injected db/sidecar/close semantics use the filesystem abstraction', () => {
  const events: string[] = [];
  const db = makeFakeDb(events);
  const existing = new Set<string>(['/workspace/.dirijen/dirijen.db']);
  const fs = makeFakeFs(existing);
  const driver: SqlDriver = {
    open: () => {
      events.push('driver-open');
      return db;
    },
  };
  const handle = openStateDatabase({
    path: '/workspace/.dirijen/dirijen.db',
    driver,
    fs,
    schemaSql: 'CREATE TABLE t (id TEXT);',
    steps: [{ kind: 'column', table: 't', column: 'extra', definition: 'TEXT' }],
    optimize: true,
  });
  assert.deepEqual(fs.mkdirs, ['/workspace/.dirijen:{"recursive":true,"mode":448}']);
  assert.ok(events.includes('exec:PRAGMA journal_mode = WAL;'));
  assert.ok(events.includes('exec:PRAGMA foreign_keys = ON;'));
  assert.ok(events.includes('exec:PRAGMA busy_timeout = 5000;'));
  assert.ok(events.includes('exec:PRAGMA synchronous = NORMAL;'));
  assert.ok(events.includes('exec:CREATE TABLE t (id TEXT);'));
  assert.ok(events.includes('exec:ALTER TABLE t ADD COLUMN extra TEXT'));
  assert.ok(events.includes('exec:PRAGMA optimize;'));
  assert.ok(fs.chmods.includes('/workspace/.dirijen/dirijen.db:600'));

  // Sidecars appearing later trigger one best-effort hardening pass.
  existing.add('/workspace/.dirijen/dirijen.db-wal');
  existing.add('/workspace/.dirijen/dirijen.db-shm');
  handle.ensureSidecarPermissions();
  const chmodCount = fs.chmods.length;
  handle.ensureSidecarPermissions();
  assert.equal(fs.chmods.length, chmodCount);
  assert.ok(fs.chmods.includes('/workspace/.dirijen/dirijen.db-wal:600'));
  assert.ok(fs.chmods.includes('/workspace/.dirijen/dirijen.db-shm:600'));

  handle.close();
  assert.ok(events.includes('exec:PRAGMA wal_checkpoint(TRUNCATE);'));
  assert.equal(events.filter((event) => event === 'close').length, 1);
  assert.equal(handle.closed, true);
  handle.close();
  assert.equal(events.filter((event) => event === 'close').length, 1);
});

test('openStateDatabase readonly skips pragmas/migrations/permissions and injected DBs are never closed', async () => {
  const events: string[] = [];
  const db = makeFakeDb(events);
  const existing = new Set<string>();
  const fs = makeFakeFs(existing);
  let openOpts: unknown;
  const driver: SqlDriver = {
    open: (path, opts) => {
      events.push(`driver-open:${path}`);
      openOpts = opts;
      return db;
    },
  };
  const readonlyHandle = openStateDatabase({
    path: '/workspace/.dirijen/dirijen.db',
    driver,
    fs,
    readonly: true,
    schemaSql: 'CREATE TABLE nope (id TEXT);',
  });
  assert.deepEqual(openOpts, { readonly: true });
  assert.equal(fs.mkdirs.length, 0);
  assert.equal(fs.chmods.length, 0);
  assert.equal(events.filter((event) => event.startsWith('exec:')).length, 0);
  readonlyHandle.close();
  assert.equal(events.filter((event) => event === 'close').length, 1);

  events.length = 0;
  const injectedDb = makeFakeDb(events);
  const injectedFs = makeFakeFs(existing);
  const injectedHandle = openStateDatabase({
    db: injectedDb,
    fs: injectedFs,
    schemaSql: 'CREATE TABLE injected (id TEXT);',
  });
  assert.equal(injectedHandle.owned, false);
  assert.equal(injectedHandle.path, null);
  assert.equal(injectedFs.mkdirs.length, 0);
  assert.equal(injectedFs.chmods.length, 0);
  assert.ok(events.includes('exec:CREATE TABLE injected (id TEXT);'));
  injectedHandle.close();
  assert.equal(events.filter((event) => event === 'close').length, 0);
});

test('openStateDatabase lenient pragmas tolerate custom drivers and async permissions use the FS port', async () => {
  const events: string[] = [];
  let failPragmas = true;
  const db: SqlDatabase = {
    prepare: () => ({ get: () => undefined, all: () => [], run: () => ({ changes: 0, lastInsertRowid: 0 }) }),
    exec: (sql) => {
      events.push(sql);
      if (failPragmas && sql.startsWith('PRAGMA ')) throw new Error('unsupported pragma');
    },
    close: () => {},
  };
  applyStateDatabasePragmas(db, { busyTimeoutMs: 123 }, { lenient: true });
  assert.ok(events.some((sql) => sql.includes('PRAGMA busy_timeout = 123;')));
  assert.throws(() => applyStateDatabasePragmas(db, { busyTimeoutMs: 123 }), /unsupported pragma/);
  failPragmas = false;

  const fs = makeFakeFs(new Set());
  await secureStateDatabasePermissions('/workspace/dirijen.db', fs, 0o600);
  assert.deepEqual(fs.asyncChmods, [
    '/workspace/dirijen.db:600',
    '/workspace/dirijen.db-wal:600',
    '/workspace/dirijen.db-shm:600',
  ]);
});

test('state database close continues after a refused checkpoint and remains idempotent', () => {
  const events: string[] = [];
  const db = makeFakeDb(events);
  const closeError = new Error('close failed');
  const handle = openStateDatabase({
    path: '/workspace/state/dirijen.db',
    driver: {
      open: () => ({
        ...db,
        exec: (sql) => {
          if (sql.includes('wal_checkpoint')) {
            events.push('checkpoint-refused');
            throw new Error('checkpoint refused');
          }
        },
        close: () => {
          events.push('close');
          throw closeError;
        },
      }),
    },
    fs: makeFakeFs(new Set()),
  });
  // checkpointStateDatabase is best-effort by public contract and returns false
  // rather than throwing. The real close failure must still reach the caller.
  assert.throws(
    () => handle.close(),
    (error: unknown) => error === closeError,
  );
  assert.equal(events.filter((event) => event === 'close').length, 1);
  assert.equal(events.filter((event) => event === 'checkpoint-refused').length, 1);
  handle.close();
  assert.equal(events.filter((event) => event === 'close').length, 1);
});

test('owned database failures close the handle and preserve the original failure', () => {
  const events: string[] = [];
  const db = makeFakeDb(events);
  const driver: SqlDriver = {
    open: () => ({
      ...db,
      exec: (sql) => {
        events.push(`exec:${sql}`);
        if (sql.startsWith('PRAGMA foreign_keys')) throw new Error('pragma rejected');
      },
    }),
  };
  assert.throws(
    () => openStateDatabase({ path: '/workspace/state/dirijen.db', driver, fs: makeFakeFs(new Set()) }),
    /pragma rejected/,
  );
  assert.equal(events.filter((event) => event === 'close').length, 1);
});
