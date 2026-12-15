/**
 * `@dirijen/exec` — the exec/NDJSON wrapper builder and helper toolkit.
 *
 * Wrappers for stdio/NDJSON CLIs use `defineExecAdapter` and the shared spec
 * types/helpers here; `@dirijen/core` knows only `AgentAdapter` / `AgentSession`.
 */

export { pageNewestFirst } from './adapters/common/history-page.ts';
export * from './adapters/common.ts';
export { type BuilderDeps, defineExecAdapter } from './adapters/exec.ts';
export { REPLAY_ATTENTION, replayMapLine } from './adapters/replay.ts';
export {
  type CommandDirectorySource,
  discoverCommandsFromSources,
  parseCommandMarkdownSummary,
} from './data/commands.ts';
export { get, isRecord, num, obj, str } from './data/get.ts';
export {
  classifyFailureMessage,
  classifyResumeError,
  epochMillis,
  extractTextBlocks,
  formatQuestionsDetail,
  mergeRuntimeEnv,
  quotaStatus,
  quotaStatusForPercent,
  resolveConfigDir,
  resolveHomeDir,
  sanitizeAuthLabel,
  truncateSessionTitle,
} from './data/helpers.ts';
export {
  mcpStatusesFromRecord,
  normalizeMcpStatus,
  readJsonConfig,
  sanitizeMcpTarget,
  stripJsonc,
} from './data/mcp.ts';
export { uniqueModels } from './data/models-spec.ts';
export { permissionModesFrom } from './data/permissions.ts';
export * from './spec.ts';
export { createEventQueue, type EventQueue } from './transport/event-queue.ts';
export { type ExecOptions, runExec } from './transport/exec.ts';
export {
  type CliExecResult,
  type CliRunner,
  createCoreCliRunner,
  type JsonRpcStdioOptions,
  type JsonRpcStdioTransport,
  readLfLines,
  startJsonRpcStdioTransport,
} from './transport/json-rpc-stdio.ts';
