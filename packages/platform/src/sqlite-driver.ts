/**
 * Bun SQLite driver (`bun:sqlite`) behind `@dirijen/platform`'s pure structural
 * `SqlDriver` / `SqlDatabase` / `SqlStatement` contract.
 *
 * Normalizes the concrete runtime difference: Bun's `Statement.get()` returns
 * `null` on misses while the portable contract uses `undefined`.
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

type BunDatabaseCtor = new (path: string, opts?: { readonly?: boolean }) => RawDatabase;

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

function loadBunSqliteCtor(): BunDatabaseCtor {
  return (require('bun:sqlite') as { Database: BunDatabaseCtor }).Database;
}

/** Create a `SqlDriver` backed by Bun's built-in `bun:sqlite`. */
export function createBunSqliteDriver(loadCtor: () => BunDatabaseCtor = loadBunSqliteCtor): SqlDriver {
  let cachedCtor: BunDatabaseCtor | null = null;
  return {
    open(path: string, opts?: SqlOpenOptions): SqlDatabase {
      if (!cachedCtor) cachedCtor = loadCtor();
      const raw = opts?.readonly ? new cachedCtor(path, { readonly: true }) : new cachedCtor(path);
      return wrapRawDatabase(raw);
    },
  };
}

let sharedDefaultDriver: SqlDriver | null = null;

/** Select and cache the default `bun:sqlite` driver. */
export function createDefaultSqlDriver(): SqlDriver {
  sharedDefaultDriver ??= createBunSqliteDriver();
  return sharedDefaultDriver;
}

/** Open a `SqlDatabase` using the default `bun:sqlite` driver (or an injected override). */
export function openSqlDatabase(
  path: string,
  opts?: SqlOpenOptions,
  driver: SqlDriver = createDefaultSqlDriver(),
): SqlDatabase {
  return driver.open(path, opts);
}
