/**
 * Runtime-portable SQLite driver (`bun:sqlite` on Bun, `node:sqlite` on Node).
 *
 * Normalizes the concrete runtime differences behind `@dirijen/platform`'s pure
 * structural `SqlDriver` / `SqlDatabase` / `SqlStatement` contract:
 *   - Read-only option spelling (`{ readonly: true }` vs `{ readOnly: true }`)
 *   - Node's two-arg `new DatabaseSync(path, undefined)` `ERR_INVALID_ARG_TYPE`
 *   - Bun's `Statement.get()` returning `null` instead of `undefined` on misses
 */

import { createRequire } from 'node:module';
import type { SqlDatabase, SqlDriver, SqlOpenOptions, SqlRunResult, SqlStatement } from './sql.ts';

interface RawStatement {
  get(...params: unknown[]): unknown;
  all(...params: unknown[]): unknown[];
  run(...params: unknown[]): SqlRunResult;
}

interface RawDatabase {
  prepare(sql: string): RawStatement;
  exec(sql: string): void;
  close(): void;
}

type DatabaseCtor<TOpts> = new (path: string, opts?: TOpts) => RawDatabase;

const require = createRequire(import.meta.url);

function wrapRawDatabase(raw: RawDatabase): SqlDatabase {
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
      raw.close();
    },
  };
}

function createLazySqliteDriver<TOpts>(
  loadCtor: () => DatabaseCtor<TOpts>,
  openRaw: (Ctor: DatabaseCtor<TOpts>, path: string, opts?: SqlOpenOptions) => SqlDatabase,
): SqlDriver {
  let cachedCtor: DatabaseCtor<TOpts> | null = null;
  return {
    open(path: string, opts?: SqlOpenOptions): SqlDatabase {
      if (!cachedCtor) cachedCtor = loadCtor();
      return openRaw(cachedCtor, path, opts);
    },
  };
}

function loadSqliteCtor<TCtor>(specifier: string, exportName: string): () => TCtor {
  return () => (require(specifier) as Record<string, TCtor>)[exportName] as TCtor;
}

/** Create a `SqlDriver` backed by Bun's built-in `bun:sqlite`. */
export function createBunSqliteDriver(
  loadCtor: () => DatabaseCtor<{ readonly?: boolean }> = loadSqliteCtor('bun:sqlite', 'Database'),
): SqlDriver {
  return createLazySqliteDriver(loadCtor, (Database, path, opts) => {
    const raw = opts?.readonly ? new Database(path, { readonly: true }) : new Database(path);
    return wrapRawDatabase(raw);
  });
}

/** Create a `SqlDriver` backed by Node's built-in `node:sqlite`. */
export function createNodeSqliteDriver(
  loadCtor: () => DatabaseCtor<{ readOnly?: boolean }> = loadSqliteCtor('node:sqlite', 'DatabaseSync'),
): SqlDriver {
  return createLazySqliteDriver(loadCtor, (DatabaseSync, path, opts) => {
    const raw = opts?.readonly ? new DatabaseSync(path, { readOnly: true }) : new DatabaseSync(path);
    return wrapRawDatabase(raw);
  });
}

const isBunRuntime = (): boolean => typeof (globalThis as { Bun?: unknown }).Bun !== 'undefined';

let sharedDefaultDriver: SqlDriver | null = null;

/** Select and cache the default SQLite driver for the active runtime (`bun:sqlite` or `node:sqlite`). */
export function createDefaultSqlDriver(): SqlDriver {
  if (!sharedDefaultDriver) {
    sharedDefaultDriver = isBunRuntime() ? createBunSqliteDriver() : createNodeSqliteDriver();
  }
  return sharedDefaultDriver;
}

/** Open a `SqlDatabase` using the active runtime's default SQLite driver (or an injected override). */
export function openSqlDatabase(
  path: string,
  opts?: SqlOpenOptions,
  driver: SqlDriver = createDefaultSqlDriver(),
): SqlDatabase {
  return driver.open(path, opts);
}
