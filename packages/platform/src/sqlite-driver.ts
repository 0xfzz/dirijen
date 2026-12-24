/**
 * Bun SQLite driver (`bun:sqlite`) behind `@dirijen/platform`'s pure structural
 * `SqlDriver` / `SqlDatabase` / `SqlStatement` contract.
 *
 * Normalizes the concrete runtime difference: Bun's `Statement.get()` returns
 * `null` on misses while the portable contract uses `undefined`.
 */

import { createRequire } from 'node:module';
import type { SqlDatabase, SqlDriver, SqlOpenOptions } from './sql.ts';
import {
  createDefaultSqlDriverFactory,
  createSqliteDriverWith,
  openSqlDatabaseWith,
  type SqliteDatabaseCtor,
} from './sqlite-driver-core.ts';

const require = createRequire(import.meta.url);

function loadBunSqliteCtor(): SqliteDatabaseCtor {
  return (require('bun:sqlite') as { Database: SqliteDatabaseCtor }).Database;
}

/** Create a `SqlDriver` backed by Bun's built-in `bun:sqlite`. */
export function createBunSqliteDriver(loadCtor: () => SqliteDatabaseCtor = loadBunSqliteCtor): SqlDriver {
  return createSqliteDriverWith(loadCtor);
}

const defaultDriverFactory = createDefaultSqlDriverFactory(loadBunSqliteCtor);

/** Select and cache the default `bun:sqlite` driver. */
export function createDefaultSqlDriver(): SqlDriver {
  return defaultDriverFactory();
}

/** Open a `SqlDatabase` using the default `bun:sqlite` driver (or an injected override). */
export function openSqlDatabase(
  path: string,
  opts?: SqlOpenOptions,
  driver: SqlDriver = createDefaultSqlDriver(),
): SqlDatabase {
  return openSqlDatabaseWith(path, opts, driver);
}
