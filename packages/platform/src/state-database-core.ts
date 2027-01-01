/**
 * Pure core for the shared SQLite state-database bootstrap.
 *
 * Kept free of `node:*` imports so the open/migrate/permission/close policy
 * can be exercised directly with fake drivers, databases, and filesystems
 * (including TLA-ts). `state-database.ts` supplies the Node/Bun defaults.
 */
import type { MkdirOptions } from '@dirijen/protocol';
import type { SqlDatabase, SqlDriver } from './sql.ts';
import { ensureColumn } from './sql-migrate.ts';

export const STATE_DATABASE_FILE_MODE = 0o600;
export const STATE_DATABASE_DIR_MODE = 0o700;
export const STATE_DATABASE_SIDECAR_SUFFIXES = ['', '-wal', '-shm'] as const;

/** Ordered schema bootstrap: one base SQL script followed by additive steps. */
export type SqlSchemaStep =
  | { readonly kind: 'sql'; readonly sql: string }
  | {
      readonly kind: 'column';
      readonly table: string;
      readonly column: string;
      readonly definition: string;
    };

/** Pragmas applied to writable state databases; `false` disables one explicitly. */
export interface StateDatabasePragmas {
  readonly journalMode?: 'WAL' | 'DELETE' | 'TRUNCATE' | 'MEMORY' | 'OFF' | false;
  readonly foreignKeys?: boolean;
  readonly busyTimeoutMs?: number | false;
  readonly synchronous?: 'OFF' | 'NORMAL' | 'FULL' | 'EXTRA' | false;
  readonly tempStore?: 'MEMORY' | 'FILE' | 'DEFAULT' | false;
  readonly pageSize?: number | false;
  readonly journalSizeLimit?: number | false;
  readonly cacheSize?: number | false;
  readonly mmapSize?: number | false;
}

/**
 * Shared defaults so every host that opens `<stateDir>/dirijen.db` (runtime,
 * coordination, web) gets the same durability/locking policy.
 */
export const DEFAULT_STATE_DATABASE_PRAGMAS: StateDatabasePragmas = {
  journalMode: 'WAL',
  foreignKeys: true,
  busyTimeoutMs: 5000,
  synchronous: 'NORMAL',
  tempStore: 'FILE',
  journalSizeLimit: 64 * 1024 * 1024,
  // A 512KB page cache and no mmap: these databases are small, and the OS file
  // cache already serves them.
  cacheSize: -512,
  mmapSize: 0,
};

const JOURNAL_MODES = new Set(['WAL', 'DELETE', 'TRUNCATE', 'MEMORY', 'OFF']);
const SYNCHRONOUS_MODES = new Set(['OFF', 'NORMAL', 'FULL', 'EXTRA']);
const TEMP_STORES = new Set(['MEMORY', 'FILE', 'DEFAULT']);

function integerPragma(label: string, value: number): number {
  if (!Number.isFinite(value)) throw new Error(`invalid PRAGMA ${label}: ${String(value)}`);
  return Math.trunc(value);
}

function pragmaStatements(pragmas: StateDatabasePragmas): readonly string[] {
  const statements: string[] = [];
  if (pragmas.pageSize !== undefined && pragmas.pageSize !== false) {
    statements.push(`PRAGMA page_size = ${integerPragma('page_size', pragmas.pageSize)};`);
  }
  if (pragmas.journalMode !== undefined && pragmas.journalMode !== false) {
    if (!JOURNAL_MODES.has(pragmas.journalMode)) {
      throw new Error(`invalid PRAGMA journal_mode: ${String(pragmas.journalMode)}`);
    }
    statements.push(`PRAGMA journal_mode = ${pragmas.journalMode};`);
  }
  if (pragmas.synchronous !== undefined && pragmas.synchronous !== false) {
    if (!SYNCHRONOUS_MODES.has(pragmas.synchronous)) {
      throw new Error(`invalid PRAGMA synchronous: ${String(pragmas.synchronous)}`);
    }
    statements.push(`PRAGMA synchronous = ${pragmas.synchronous};`);
  }
  if (pragmas.foreignKeys !== undefined) {
    statements.push(`PRAGMA foreign_keys = ${pragmas.foreignKeys ? 'ON' : 'OFF'};`);
  }
  if (pragmas.busyTimeoutMs !== undefined && pragmas.busyTimeoutMs !== false) {
    const timeout = Math.max(0, integerPragma('busy_timeout', pragmas.busyTimeoutMs));
    statements.push(`PRAGMA busy_timeout = ${timeout};`);
  }
  if (pragmas.tempStore !== undefined && pragmas.tempStore !== false) {
    if (!TEMP_STORES.has(pragmas.tempStore)) {
      throw new Error(`invalid PRAGMA temp_store: ${String(pragmas.tempStore)}`);
    }
    statements.push(`PRAGMA temp_store = ${pragmas.tempStore};`);
  }
  if (pragmas.journalSizeLimit !== undefined && pragmas.journalSizeLimit !== false) {
    statements.push(
      `PRAGMA journal_size_limit = ${Math.max(0, integerPragma('journal_size_limit', pragmas.journalSizeLimit))};`,
    );
  }
  if (pragmas.cacheSize !== undefined && pragmas.cacheSize !== false) {
    statements.push(`PRAGMA cache_size = ${integerPragma('cache_size', pragmas.cacheSize)};`);
  }
  if (pragmas.mmapSize !== undefined && pragmas.mmapSize !== false) {
    statements.push(`PRAGMA mmap_size = ${Math.max(0, integerPragma('mmap_size', pragmas.mmapSize))};`);
  }
  return statements;
}

/** Apply WAL/foreign-key/busy-timeout (plus optional tuning) pragmas. */
export function applyStateDatabasePragmas(
  db: SqlDatabase,
  overrides: StateDatabasePragmas = {},
  opts: { readonly lenient?: boolean } = {},
): void {
  const merged: StateDatabasePragmas = { ...DEFAULT_STATE_DATABASE_PRAGMAS };
  for (const [key, value] of Object.entries(overrides)) {
    if (value !== undefined) (merged as Record<string, unknown>)[key] = value;
  }
  for (const statement of pragmaStatements(merged)) {
    try {
      db.exec(statement);
    } catch (error) {
      if (opts.lenient !== true) throw error;
      // Some in-memory or custom drivers do not implement every pragma.
    }
  }
}

/** Apply idempotent base schema SQL followed by `ensureColumn` migrations. */
export function applyStateSchema(
  db: SqlDatabase,
  schemaSql?: string,
  steps: readonly SqlSchemaStep[] = [],
): void {
  if (schemaSql !== undefined && schemaSql.trim() !== '') db.exec(schemaSql);
  for (const step of steps) {
    if (step.kind === 'sql') db.exec(step.sql);
    else ensureColumn(db, step.table, step.column, step.definition);
  }
}

/** Best-effort WAL checkpoint; returns false when the engine refuses. */
export function checkpointStateDatabase(
  db: SqlDatabase,
  mode: 'PASSIVE' | 'FULL' | 'RESTART' | 'TRUNCATE' = 'TRUNCATE',
): boolean {
  try {
    db.exec(`PRAGMA wal_checkpoint(${mode});`);
    return true;
  } catch {
    return false;
  }
}

/** Narrow filesystem surface for database directory/permission handling. */
export interface StateDatabaseFs {
  existsSync(path: string): boolean;
  chmodSync(path: string, mode: number): void;
  mkdirSync?(path: string, options?: MkdirOptions | number): string | undefined;
  chmodIfExists?(path: string, mode: number): Promise<void>;
}

/** Synchronously tighten `db`, `-wal`, and `-shm` permissions when present. */
export function secureStateDatabasePermissionsSync(
  dbPath: string,
  fs: StateDatabaseFs,
  mode: number = STATE_DATABASE_FILE_MODE,
): void {
  for (const suffix of STATE_DATABASE_SIDECAR_SUFFIXES) {
    const file = `${dbPath}${suffix}`;
    if (!fs.existsSync(file)) continue;
    try {
      fs.chmodSync(file, mode);
    } catch {
      // Best effort on platforms/filesystems where chmod is unavailable.
    }
  }
}

export interface StateDatabaseOptions {
  /** File path, or `':memory:'`/omitted for an in-memory database. */
  readonly path?: string;
  /** Externally owned database (e.g. tests); never closed or chmodded. */
  readonly db?: SqlDatabase;
  readonly driver?: SqlDriver;
  /** Read-only opens skip pragmas, migrations, and permission changes. */
  readonly readonly?: boolean;
  readonly schemaSql?: string;
  readonly steps?: readonly SqlSchemaStep[];
  readonly pragmas?: StateDatabasePragmas;
  /** Ignore unsupported pragmas instead of failing the open. */
  readonly lenientPragmas?: boolean;
  readonly fs?: StateDatabaseFs;
  readonly fileMode?: number;
  readonly directoryMode?: number;
  readonly createDirectory?: boolean;
  readonly checkpointOnClose?: boolean;
  /** Best-effort `PRAGMA optimize` after schema/migrations. */
  readonly optimize?: boolean;
}

export interface StateDatabaseDefaults {
  readonly driver: SqlDriver;
  readonly fs: StateDatabaseFs;
  /** Platform path helper; kept injectable so this core stays portable. */
  readonly dirname: (path: string) => string;
}

export interface StateDatabase {
  readonly db: SqlDatabase;
  /** Filesystem path for file-backed owned databases; null for memory/injected. */
  readonly path: string | null;
  readonly readonly: boolean;
  readonly owned: boolean;
  readonly closed: boolean;
  /** Tighten owner-only permissions on the db and any present sidecars. */
  securePermissions(): void;
  /** One-shot sidecar hardening once WAL/SHM appears (writable owned file DBs). */
  ensureSidecarPermissions(): void;
  checkpoint(mode?: 'PASSIVE' | 'FULL' | 'RESTART' | 'TRUNCATE'): boolean;
  /** Checkpoint (when configured), close owned DB, then re-apply permissions. */
  close(): void;
  /** Async close variant using the FileSystem port for chmod. */
  closeAsync(): Promise<void>;
}

function isRealPath(path: string): boolean {
  return path !== ':memory:' && !path.startsWith('file::memory:');
}

/**
 * Open/initialize a state database. Synchronous by design: SQLite operations
 * are synchronous and coordination's store lifecycle is synchronous; async
 * hosts can await `closeAsync()` and `secureStateDatabasePermissions()`.
 */
export function openStateDatabaseCore(
  opts: StateDatabaseOptions,
  defaults: StateDatabaseDefaults,
): StateDatabase {
  const readonly = opts.readonly === true;
  const owned = opts.db === undefined;
  const connectionPath = opts.path ?? ':memory:';
  const realPath = owned && isRealPath(connectionPath);
  const fs = opts.fs ?? defaults.fs;
  const fileMode = opts.fileMode ?? STATE_DATABASE_FILE_MODE;
  const directoryMode = opts.directoryMode ?? STATE_DATABASE_DIR_MODE;
  const checkpointOnClose = opts.checkpointOnClose !== false;

  if (owned && realPath && !readonly && opts.createDirectory !== false) {
    if (fs.mkdirSync === undefined) {
      throw new Error('state database filesystem does not support mkdirSync');
    }
    fs.mkdirSync(defaults.dirname(connectionPath), { recursive: true, mode: directoryMode });
  }

  const db =
    opts.db ??
    (opts.driver ?? defaults.driver).open(connectionPath, readonly ? { readonly: true } : undefined);

  if (!readonly) {
    try {
      applyStateDatabasePragmas(db, opts.pragmas, { lenient: opts.lenientPragmas === true });
      applyStateSchema(db, opts.schemaSql, opts.steps);
      if (opts.optimize === true) {
        try {
          db.exec('PRAGMA optimize;');
        } catch {
          // Statistics refresh is best-effort.
        }
      }
      if (realPath) secureStateDatabasePermissionsSync(connectionPath, fs, fileMode);
    } catch (error) {
      if (!owned) throw error;
      try {
        db.close();
      } catch (closeError) {
        throw new AggregateError([error, closeError], 'state database initialization and cleanup failed', {
          cause: error,
        });
      }
      throw error;
    }
  }

  let closed = false;
  let sidecarDone = false;
  const dbPath = realPath ? connectionPath : null;

  const secureSync = (): void => {
    if (dbPath === null) return;
    secureStateDatabasePermissionsSync(dbPath, fs, fileMode);
  };

  const finishClose = (): boolean => {
    if (closed) return false;
    closed = true;
    if (!owned) return false;
    const failures: unknown[] = [];
    const attempt = (cleanup: () => void): void => {
      try {
        cleanup();
      } catch (error) {
        failures.push(error);
      }
    };
    // A failed checkpoint must not strand the connection or its permission
    // cleanup. Mark first so repeated close calls cannot run partial work again.
    if (!readonly && dbPath !== null && checkpointOnClose) {
      attempt(() => checkpointStateDatabase(db, 'TRUNCATE'));
    }
    attempt(() => db.close());
    if (!readonly && dbPath !== null) attempt(secureSync);
    if (failures.length === 1) throw failures[0];
    if (failures.length > 1) {
      throw new AggregateError(failures, 'state database close failed', { cause: failures[0] });
    }
    return true;
  };

  return {
    db,
    path: dbPath,
    readonly,
    owned,
    get closed() {
      return closed;
    },
    securePermissions() {
      if (!readonly) secureSync();
    },
    ensureSidecarPermissions() {
      if (sidecarDone || closed || !owned || readonly || dbPath === null) return;
      const hasSidecar = fs.existsSync(`${dbPath}-wal`) || fs.existsSync(`${dbPath}-shm`);
      if (!hasSidecar) return;
      sidecarDone = true;
      secureSync();
    },
    checkpoint(mode = 'TRUNCATE') {
      return checkpointStateDatabase(db, mode);
    },
    close() {
      finishClose();
    },
    async closeAsync() {
      if (closed) return;
      const didClose = finishClose();
      if (!didClose || readonly || dbPath === null) return;
      if (fs.chmodIfExists !== undefined) {
        for (const suffix of STATE_DATABASE_SIDECAR_SUFFIXES) {
          try {
            await fs.chmodIfExists(`${dbPath}${suffix}`, fileMode);
          } catch {
            // Best effort on platforms/filesystems where chmod is unavailable.
          }
        }
      } else {
        secureSync();
      }
    },
  };
}
