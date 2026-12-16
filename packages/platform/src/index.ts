/**
 * `@dirijen/platform` — concrete OS and SQLite bindings for `@dirijen/protocol`.
 *
 * The `AdapterCtx` interface lives in `@dirijen/protocol`; this package provides
 * its concrete Node/Bun implementation (process spawning, filesystem, env, clock,
 * logging) along with the portable `SqlDriver` contract and SQLite drivers.
 * No session state, no protocol engine: a fake context in tests replaces it.
 */

export { createCtx } from './ctx.ts';
export type {
  SqlDatabase,
  SqlDriver,
  SqlOpenOptions,
  SqlRunResult,
  SqlStatement,
} from './sql.ts';
export {
  createBunSqliteDriver,
  createDefaultSqlDriver,
  createNodeSqliteDriver,
  openSqlDatabase,
} from './sqlite-driver.ts';
