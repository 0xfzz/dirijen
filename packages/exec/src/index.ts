/**
 * `@dirijen/exec` — the exec/NDJSON wrapper builder.
 *
 * Wrappers for stdio/NDJSON CLIs use `defineExecAdapter` and the exec spec
 * types/helpers here (`@dirijen/harness-kit` supplies the transport-neutral
 * helpers, re-exported below for convenience); `@dirijen/protocol` knows only
 * `AgentAdapter` / `AgentSession`.
 */

export {
  type AdapterIntegrationHandlers,
  type AdapterIntegrationMethods,
  attentionFor,
  type CapabilityInput,
  type CliExecResult,
  type CliRunner,
  type CommandDirectorySource,
  capabilitiesFor,
  classifyFailureMessage,
  classifyResumeError,
  containsInlineMedia,
  createAdapterIntegrationMethods,
  createCoreCliRunner,
  createEventQueue,
  createJsonRpcPendingRegistry,
  discoverCommandsFromSources,
  type EventQueue,
  epochMillis,
  extractTextBlocks,
  extractToolContent,
  formatQuestionsDetail,
  get,
  isRecord,
  type JsonRpcPendingRegistry,
  type JsonRpcRequestOptions,
  type JsonRpcStdioOptions,
  type JsonRpcStdioTransport,
  type LaunchCapabilitiesInput,
  loginWith,
  mcpEnvRecord,
  mcpStatusesFromRecord,
  mergeRuntimeEnv,
  modelsWith,
  normalizeMcpStatus,
  normalizeToolEvent,
  num,
  obj,
  pageNewestFirst,
  parseCommandMarkdownSummary,
  parseJsonc,
  parseJsonOrJsonc,
  permissionModesFrom,
  probeWith,
  quotaStatus,
  quotaStatusForPercent,
  readableContentText,
  readJsonConfig,
  readLfLines,
  readMutableConfigObject,
  redactInlineBinary,
  resolveConfigDir,
  resolveHomeDir,
  sanitizeAuthLabel,
  sanitizeMcpTarget,
  spawnStdioProcess,
  startJsonRpcStdioTransport,
  str,
  stripJsonc,
  syncSpawnEnv,
  type ToolNormalizerSpec,
  type ToolPayloadFormat,
  type ToolSubjectKeyAliases,
  toolFileChangesFromInput,
  toolFileChangesFromResult,
  truncateSessionTitle,
  truncateText,
  uniqueModels,
  updateJsonConfigObject,
  validateSpec,
} from '@dirijen/harness-kit';
export * from './adapter-loader.ts';
export * from './adapters/common.ts';
export { type BuilderDeps, defineExecAdapter } from './adapters/exec.ts';
export {
  DEFAULT_CONTROL_REPLY_MS,
  type OpenExecSessionOptions,
  openExecSession,
} from './adapters/exec-session.ts';
export { REPLAY_ATTENTION, replayMapLine } from './adapters/replay.ts';
export * from './spec.ts';
export { type ExecOptions, runExec } from './transport/exec.ts';
