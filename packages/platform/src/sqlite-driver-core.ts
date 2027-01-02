/**
 * Pure adapter rules for the Bun SQLite driver, split from `sqlite-driver.ts`
 * so the loader/require binding and the database normalization can be tested
 * with fake databases without native SQLite.
 */
import type { SqlDatabase, SqlDriver, SqlOpenOptions, SqlRunResult, SqlStatement } from './sql.ts';

export interface RawStatement {
  get(...params: unknown[]): unknown;
  all(...params: unknown[]): unknown[];
  run(...params: unknown[]): SqlRunResult;
}

export interface RawDatabase {
  prepare(sql: string): RawStatement;
  exec(sql: string): void;
  close(throwOnError?: boolean): void;
}

export type SqliteDatabaseCtor = new (path: string, opts?: { readonly?: boolean }) => RawDatabase;

/** Normalize a raw Bun database: misses become `undefined`, not `null`. */
export function wrapRawDatabase(raw: RawDatabase): SqlDatabase {
  return {
    prepare(sql: string): SqlStatement {
      const stmt = raw.prepare(sql);
      return {
        get(...params: unknown[]): unknown | undefined {
          const row = stmt.get(...params);
          return row === null ? undefined : row;
        },
        all(...params: unknown[]): unknown[] {
          return stmt.all(...params);
        },
        run(...params: unknown[]): SqlRunResult {
          return stmt.run(...params);
        },
      };
    },
    exec(sql: string): void {
      raw.exec(sql);
    },
    close(): void {
      // A plain close keeps the files open until every statement is garbage-collected,
      // and Windows then refuses to delete them. `true` releases them now.
      raw.close(true);
    },
  };
}

/** Driver that loads the database constructor lazily once, then reuses it. */
export function createSqliteDriverWith(loadCtor: () => SqliteDatabaseCtor): SqlDriver {
  let cachedCtor: SqliteDatabaseCtor | null = null;
  return {
    open(path: string, opts?: SqlOpenOptions): SqlDatabase {
      if (!cachedCtor) cachedCtor = loadCtor();
      const raw = opts?.readonly ? new cachedCtor(path, { readonly: true }) : new cachedCtor(path);
      return wrapRawDatabase(raw);
    },
  };
}

/** Factory for the process-wide shared default driver (driver cached, ctor loaded on first open). */
export function createDefaultSqlDriverFactory(loadCtor: () => SqliteDatabaseCtor): () => SqlDriver {
  let sharedDefaultDriver: SqlDriver | null = null;
  return () => {
    sharedDefaultDriver ??= createSqliteDriverWith(loadCtor);
    return sharedDefaultDriver;
  };
}

/** Open a database through a specific driver. */
export function openSqlDatabaseWith(
  path: string,
  opts: SqlOpenOptions | undefined,
  driver: SqlDriver,
): SqlDatabase {
  return driver.open(path, opts);
}
