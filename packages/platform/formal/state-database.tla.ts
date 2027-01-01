/**
 * DIRECT — exercises `packages/platform/src/state-database-core.ts`
 * (`openStateDatabaseCore`, `applyStateDatabasePragmas`,
 * `applyStateSchema`, `secureStateDatabasePermissionsSync`,
 * `checkpointStateDatabase`) with fake `SqlDriver`/`SqlDatabase`/FS ports.
 *
 * State: `lastCase` selects one bootstrap/permission/close scenario;
 * `caseHolds` records its evaluation.
 * Bounds: 8 fixed literal scenarios; no generated inputs.
 * Properties: writable owned file DBs create parent dirs, apply shared pragmas
 * (WAL/foreign_keys/busy_timeout/synchronous/temp_store), schema SQL and
 * ensureColumn steps, tighten db/-wal/-shm to 0600 (initial + one-shot
 * sidecar), best-effort checkpoint then close idempotently; readonly opens
 * skip pragmas/schema/permissions; memory DBs skip path chmod/checkpoint;
 * injected DBs are migrated but never closed/chmodded; lenient pragmas ignore
 * engine errors; checkpoint failures return false without throwing.
 * Exclusions: real `bun:sqlite`, real filesystem modes/directories, async
 * `closeAsync`/`secureStateDatabasePermissions` (thin FileSystem bindings),
 * concurrent writers, PRAGMA semantics beyond emitted SQL.
 * @covers packages/platform/src/state-database-core.ts
 * @covers packages/platform/src/state-database.ts
 */
import type { SqlDatabase, SqlDriver, SqlRunResult } from '../src/sql.ts';
import {
  applyStateDatabasePragmas,
  checkpointStateDatabase,
  openStateDatabaseCore,
  STATE_DATABASE_FILE_MODE,
  type StateDatabaseDefaults,
  type StateDatabaseFs,
  secureStateDatabasePermissionsSync,
} from '../src/state-database-core.ts';

type CaseId =
  | 'owned_path_writable'
  | 'owned_path_readonly'
  | 'owned_memory_writable'
  | 'injected_writable'
  | 'injected_readonly'
  | 'pragmas_lenient_and_secure_helper'
  | 'checkpoint_failure'
  | 'driver_override';

let lastCase: CaseId | 'none' = 'none';
let caseHolds = true;

interface FakeWorld {
  readonly events: string[];
  readonly db: SqlDatabase;
  readonly driver: SqlDriver;
  readonly fs: StateDatabaseFs;
  readonly existing: Set<string>;
  readonly mkdirs: string[];
  readonly chmods: string[];
  readonly opened: Array<{ path: string; readonly: boolean }>;
}

const makeWorld = (initialExisting: readonly string[] = []): FakeWorld => {
  const events: string[] = [];
  const existing = new Set<string>(initialExisting);
  const mkdirs: string[] = [];
  const chmods: string[] = [];
  const opened: Array<{ path: string; readonly: boolean }> = [];
  const result: SqlRunResult = { changes: 0, lastInsertRowid: 0 };
  const db: SqlDatabase = {
    prepare: () => ({
      get: () => undefined,
      all: () => [],
      run: () => result,
    }),
    exec: (sql) => {
      events.push(`exec:${sql}`);
    },
    close: () => {
      events.push('close');
    },
  };
  const driver: SqlDriver = {
    open: (path, opts) => {
      opened.push({ path, readonly: opts?.readonly === true });
      events.push(`open:${path}:${opts?.readonly === true ? 'ro' : 'rw'}`);
      return db;
    },
  };
  const fs: StateDatabaseFs = {
    existsSync: (path) => existing.has(path),
    chmodSync: (path, mode) => {
      chmods.push(`${path}:${mode.toString(8)}`);
      events.push(`chmod:${path}:${mode.toString(8)}`);
    },
    mkdirSync: (path, options) => {
      mkdirs.push(`${path}:${JSON.stringify(options)}`);
      events.push(`mkdir:${path}`);
      return undefined;
    },
  };
  return { events, db, driver, fs, existing, mkdirs, chmods, opened };
};

const defaultsFor = (world: FakeWorld): StateDatabaseDefaults => ({
  driver: world.driver,
  fs: world.fs,
  dirname: (path) => path.slice(0, path.lastIndexOf('/')),
});

const schemaSql = 'CREATE TABLE IF NOT EXISTS items (id TEXT PRIMARY KEY);';

const evaluate = (id: CaseId): boolean => {
  if (id === 'owned_path_writable') {
    const world = makeWorld(['/state/dirijen.db']);
    const handle = openStateDatabaseCore(
      {
        path: '/state/dirijen.db',
        schemaSql,
        steps: [{ kind: 'column', table: 'items', column: 'title', definition: 'TEXT' }],
        pragmas: { pageSize: 8192 },
      },
      defaultsFor(world),
    );
    if (world.opened.length !== 1 || world.opened[0]?.path !== '/state/dirijen.db') return false;
    if (world.opened[0]?.readonly !== false) return false;
    if (world.mkdirs.join('|') !== `/state:{"recursive":true,"mode":448}`) return false;
    const exec = (needle: string): boolean => world.events.includes(`exec:${needle}`);
    if (!exec('PRAGMA page_size = 8192;')) return false;
    if (!exec('PRAGMA journal_mode = WAL;')) return false;
    if (!exec('PRAGMA synchronous = NORMAL;')) return false;
    if (!exec('PRAGMA foreign_keys = ON;')) return false;
    if (!exec('PRAGMA busy_timeout = 5000;')) return false;
    if (!exec('PRAGMA temp_store = FILE;')) return false;
    if (!exec('PRAGMA cache_size = -512;')) return false;
    if (!exec('PRAGMA mmap_size = 0;')) return false;
    if (!exec(schemaSql)) return false;
    if (!exec('ALTER TABLE items ADD COLUMN title TEXT')) return false;
    if (!world.chmods.includes(`/state/dirijen.db:${STATE_DATABASE_FILE_MODE.toString(8)}`)) return false;
    if (handle.closed) return false;

    world.existing.add('/state/dirijen.db-wal');
    world.existing.add('/state/dirijen.db-shm');
    handle.ensureSidecarPermissions();
    const count = world.chmods.length;
    handle.ensureSidecarPermissions();
    if (world.chmods.length !== count) return false;
    if (!world.chmods.includes('/state/dirijen.db-wal:600')) return false;
    if (!world.chmods.includes('/state/dirijen.db-shm:600')) return false;

    handle.close();
    const closeEvents = world.events.filter((event) => event === 'close');
    if (closeEvents.length !== 1) return false;
    if (!exec('PRAGMA wal_checkpoint(TRUNCATE);')) return false;
    handle.close();
    if (world.events.filter((event) => event === 'close').length !== 1) return false;
    return handle.closed;
  }
  if (id === 'owned_path_readonly') {
    const world = makeWorld(['/state/dirijen.db']);
    const handle = openStateDatabaseCore(
      {
        path: '/state/dirijen.db',
        readonly: true,
        schemaSql,
        steps: [{ kind: 'column', table: 'items', column: 'title', definition: 'TEXT' }],
      },
      defaultsFor(world),
    );
    if (world.opened[0]?.readonly !== true) return false;
    if (world.mkdirs.length !== 0 || world.chmods.length !== 0) return false;
    if (world.events.some((event) => event.startsWith('exec:'))) return false;
    handle.ensureSidecarPermissions();
    if (world.chmods.length !== 0) return false;
    handle.close();
    if (world.events.filter((event) => event === 'close').length !== 1) return false;
    return !world.events.some((event) => event.includes('wal_checkpoint'));
  }
  if (id === 'owned_memory_writable') {
    const world = makeWorld();
    const handle = openStateDatabaseCore({ schemaSql }, defaultsFor(world));
    if (world.opened[0]?.path !== ':memory:' || world.opened[0]?.readonly !== false) return false;
    if (world.mkdirs.length !== 0 || world.chmods.length !== 0) return false;
    if (!world.events.includes(`exec:${schemaSql}`)) return false;
    if (handle.path !== null || handle.owned !== true) return false;
    handle.close();
    return (
      world.events.filter((event) => event === 'close').length === 1 &&
      !world.events.some((event) => event.includes('wal_checkpoint'))
    );
  }
  if (id === 'injected_writable' || id === 'injected_readonly') {
    const writable = id === 'injected_writable';
    const world = makeWorld(['/state/other.db']);
    const handle = openStateDatabaseCore(
      {
        db: world.db,
        path: '/state/other.db',
        readonly: !writable,
        schemaSql,
        steps: [{ kind: 'column', table: 'items', column: 'title', definition: 'TEXT' }],
      },
      defaultsFor(world),
    );
    if (world.opened.length !== 0) return false;
    if (world.mkdirs.length !== 0 || world.chmods.length !== 0) return false;
    if (handle.path !== null || handle.owned !== false) return false;
    if (writable) {
      if (!world.events.includes(`exec:${schemaSql}`)) return false;
      if (!world.events.includes('exec:PRAGMA journal_mode = WAL;')) return false;
      if (!world.events.includes('exec:ALTER TABLE items ADD COLUMN title TEXT')) return false;
    } else if (world.events.some((event) => event.startsWith('exec:'))) {
      return false;
    }
    handle.ensureSidecarPermissions();
    handle.close();
    return !world.events.includes('close') && world.chmods.length === 0;
  }
  if (id === 'pragmas_lenient_and_secure_helper') {
    let fail = true;
    const events: string[] = [];
    const result: SqlRunResult = { changes: 0, lastInsertRowid: 0 };
    const db: SqlDatabase = {
      prepare: () => ({ get: () => undefined, all: () => [], run: () => result }),
      exec: (sql) => {
        events.push(sql);
        if (fail && sql.startsWith('PRAGMA ')) throw new Error('unsupported pragma');
      },
      close: () => {},
    };
    applyStateDatabasePragmas(db, { busyTimeoutMs: 123 }, { lenient: true });
    if (!events.includes('PRAGMA busy_timeout = 123;')) return false;
    let threw = false;
    try {
      applyStateDatabasePragmas(db, { busyTimeoutMs: 123 });
    } catch {
      threw = true;
    }
    if (!threw) return false;
    fail = false;
    const world = makeWorld(['/db', '/db-wal', '/db-shm']);
    secureStateDatabasePermissionsSync('/db', world.fs, 0o600);
    return world.chmods.join('|') === '/db:600|/db-wal:600|/db-shm:600';
  }
  if (id === 'checkpoint_failure') {
    const result: SqlRunResult = { changes: 0, lastInsertRowid: 0 };
    const db: SqlDatabase = {
      prepare: () => ({ get: () => undefined, all: () => [], run: () => result }),
      exec: () => {
        throw new Error('no checkpoint');
      },
      close: () => {},
    };
    return checkpointStateDatabase(db, 'PASSIVE') === false;
  }
  const events: string[] = [];
  const world = makeWorld();
  const overrideDb: SqlDatabase = {
    prepare: () => ({ get: () => undefined, all: () => [], run: () => ({ changes: 0, lastInsertRowid: 0 }) }),
    exec: (sql) => {
      events.push(sql);
    },
    close: () => {},
  };
  const overrideDriver: SqlDriver = {
    open: (path) => {
      events.push(`override-open:${path}`);
      return overrideDb;
    },
  };
  const handle = openStateDatabaseCore({ path: '/x/db', driver: overrideDriver }, defaultsFor(world));
  handle.close();
  return events.includes('override-open:/x/db') && world.opened.length === 0 && handle.closed;
};

export const checkStateDatabaseCase = (id: CaseId) => {
  lastCase = id;
  caseHolds = evaluate(id);
};

export const stateDatabaseCasesHold = () => lastCase === 'none' || caseHolds;
