/**
 * `@dirijen/platform` — concrete OS and SQLite bindings for `@dirijen/protocol`.
 *
 * The `AdapterCtx` interface lives in `@dirijen/protocol`; this package provides
 * its concrete Bun implementation (process spawning, filesystem, env, clock,
 * logging) along with the portable `SqlDriver` contract and SQLite drivers.
 * No session state, no protocol engine: a fake context in tests replaces it.
 */

export { createFs } from './ctx/fs.ts';
export { createCtx } from './ctx.ts';
export * from './fs.ts';
export {
  createCliGitRunner,
  defaultGitRunner,
  GIT_DEFAULT_MAX_BYTES,
  GIT_DEFAULT_TIMEOUT_MS,
  type GitExecOptions,
  type GitExecResult,
  type GitRunner,
} from './git.ts';
export {
  type JsonDecoder,
  type JsonTextSource,
  parseJsonText,
  readJsonFile,
  readJsonFileSync,
  readJsonFrom,
  type WriteJsonAtomicOptions,
  writeJsonAtomic,
} from './json-file.ts';
export {
  importContainedModule,
  resolveContainedEntry,
} from './module-loader.ts';
export { isProcessAlive } from './process.ts';
export { sleep } from './sleep.ts';
export type {
  SqlDatabase,
  SqlDriver,
  SqlOpenOptions,
  SqlRunResult,
  SqlStatement,
} from './sql.ts';
export { ensureColumn, tableColumns } from './sql-migrate.ts';
export {
  createBunSqliteDriver,
  createDefaultSqlDriver,
  openSqlDatabase,
} from './sqlite-driver.ts';
export {
  createDirectory,
  createWorkspaceFsService,
  listDirectoryFolders,
  listWorkspaceFiles,
  type WorkspaceFsDirEntry,
  type WorkspaceFsDirsResponse,
  WorkspaceFsError,
  type WorkspaceFsFileEntry,
  type WorkspaceFsFilesResponse,
  type WorkspaceFsService,
  type WorkspaceFsServiceOptions,
} from './workspace-fs.ts';
