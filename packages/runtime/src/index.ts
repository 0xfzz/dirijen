/**
 * `@dirijen/runtime` — the harness-agnostic execution engine.
 *
 * Sessions, turns, the ordered event bus, policy, attention routing,
 * transcript projection, SQLite persistence, and recall. This package knows
 * no concrete harness: wrappers arrive as constructed `AgentAdapter` values
 * from `@dirijen/protocol/adapter` contract implementations.
 *
 * Types and pure helpers live in `@dirijen/protocol`; OS/SQLite bindings live in
 * `@dirijen/platform` (and are re-exported here for hosts).
 */

export {
  createBunSqliteDriver,
  createCtx,
  createDefaultSqlDriver,
  openSqlDatabase,
  type SqlDatabase,
  type SqlDriver,
  type SqlOpenOptions,
  type SqlRunResult,
  type SqlStatement,
} from '@dirijen/platform';
export * from './prompt-block.ts';
export { REDACTED, redactSecrets } from './redact.ts';
export { createDirijen, createDirijenReadOnly, type DirijenRuntimeOptions } from './runtime.ts';
export type { SessionLaunchOverride } from './sessions/session/handles.ts';
export { project } from './transcript.ts';
export {
  buildSessionView,
  compileTranscript,
  invalidateCompiledViews,
  resolveCompiledPointer,
} from './views/compiler.ts';
