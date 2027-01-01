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
export * from '@dirijen/protocol/prompt-block';
export {
  DEFAULT_MEDIA_LIMITS,
  DEFAULT_SEARCH_LIMITS,
  DEFAULT_TRANSCRIPT_LIMITS,
  DEFAULT_VIEW_LIMITS,
  type MediaLimits,
  resolveMediaLimits,
  resolveSearchLimits,
  resolveTranscriptLimits,
  resolveViewLimits,
  type SearchLimits,
  type TranscriptLimits,
  type ViewLimits,
} from './config/limits.ts';
export * from './daemon/index.ts';
export { ingestToolEvent, mediaIdsFromStreamItem } from './media.ts';
export {
  DEFAULT_RECALL_POLICY,
  type RecallInstructionNotes,
  type RecallInstructions,
  type RecallPolicy,
  type ResolvedRecallInstructions,
  resolveRecallInstructions,
  resolveRecallPolicy,
} from './recall/config.ts';
export {
  createRedactor,
  DEFAULT_REDACTION_RULES,
  REDACTED,
  type RedactionResult,
  type RedactionRule,
  type Redactor,
  redactSecrets,
} from './redact.ts';
export { createDirijen, createDirijenReadOnly, type DirijenRuntimeOptions } from './runtime.ts';
export * from './sessions/gate/agent-gate.ts';
export { onBusyFor } from './sessions/session/commands.ts';
export type { SessionLaunchOverride } from './sessions/session/handles.ts';
export * from './sessions/session/mcp-surface.ts';
export * from './sessions/session/skill-preload.ts';
export * from './skills/index.ts';
export { project } from './transcript.ts';
export {
  buildSessionView,
  type CompileTranscriptInput,
  compileTranscript,
  createTranscriptCompiler,
  invalidateCompiledViews,
  resolveCompiledPointer,
  type TranscriptCompiler,
  type TranscriptCompilerOptions,
} from './views/compiler.ts';
