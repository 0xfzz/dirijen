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
  createAdapterIntegrationMethods,
  createCoreCliRunner,
  createEventQueue,
  discoverCommandsFromSources,
  type EventQueue,
  epochMillis,
  extractTextBlocks,
  formatQuestionsDetail,
  get,
  isRecord,
  type JsonRpcStdioOptions,
  type JsonRpcStdioTransport,
  type LaunchCapabilitiesInput,
  loginWith,
  mcpEnvRecord,
  mcpStatusesFromRecord,
  mergeRuntimeEnv,
  modelsWith,
  normalizeMcpStatus,
  num,
  obj,
  pageNewestFirst,
  parseCommandMarkdownSummary,
  permissionModesFrom,
  probeWith,
  quotaStatus,
  quotaStatusForPercent,
  readJsonConfig,
  readLfLines,
  readMutableConfigObject,
  resolveConfigDir,
  resolveHomeDir,
  sanitizeAuthLabel,
  sanitizeMcpTarget,
  startJsonRpcStdioTransport,
  str,
  stripJsonc,
  truncateSessionTitle,
  truncateText,
  uniqueModels,
  updateJsonConfigObject,
  validateSpec,
} from '@dirijen/harness-kit';
export * from './adapter-loader.ts';
export * from './adapters/common.ts';
export { type BuilderDeps, defineExecAdapter } from './adapters/exec.ts';
export { REPLAY_ATTENTION, replayMapLine } from './adapters/replay.ts';
export * from './spec.ts';
export { type ExecOptions, runExec } from './transport/exec.ts';
