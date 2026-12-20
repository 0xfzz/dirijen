/**
 * `@dirijen/harness-kit` — transport-neutral helpers and base specs for
 * Dirijen harness wrappers and protocol toolkits (`@dirijen/exec`, `@dirijen/acp`, …).
 */

export {
  attentionFor,
  type CapabilityInput,
  capabilitiesFor,
  type LaunchCapabilitiesInput,
} from './common/capabilities.ts';
export { pageNewestFirst } from './common/history-page.ts';
export { loginWith, modelsWith, probeWith } from './common/probe.ts';
export { validateSpec } from './common/validate.ts';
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
  truncateText,
} from './data/helpers.ts';
export {
  type AdapterIntegrationHandlers,
  type AdapterIntegrationMethods,
  assertSafeIntegrationName,
  createAdapterIntegrationMethods,
  globalSkillsRoot,
  inspectMcpTarget,
  inspectSkillTarget,
  installSkillTarget,
  mcpEnvRecord,
  readMutableConfigObject,
  skillDirFor,
  skillFileFor,
  updateJsonConfigObject,
} from './data/integrations.ts';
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
export {
  type CliExecResult,
  type CliRunner,
  createCoreCliRunner,
  type JsonRpcStdioOptions,
  type JsonRpcStdioTransport,
  readLfLines,
  startJsonRpcStdioTransport,
} from './transport/json-rpc-stdio.ts';
