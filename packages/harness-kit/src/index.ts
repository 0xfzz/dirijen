/**
 * `@dirijen/harness-kit` — transport-neutral helpers and base specs for
 * Dirijen harness wrappers and protocol toolkits (`@dirijen/exec`, `@dirijen/acp`, …).
 */

export { type AssembleAdapterOptions, assembleAdapter } from './common/assemble.ts';
export {
  attentionFor,
  type CapabilityInput,
  capabilitiesFor,
  type LaunchCapabilitiesInput,
} from './common/capabilities.ts';
export { pageNewestFirst, releaseEvictedToolCalls } from './common/history-page.ts';
export type { LoginStreams } from './common/probe.ts';
export { loginWith, modelsWith, probeWith } from './common/probe.ts';
export { validateSpec } from './common/validate.ts';
export {
  type CommandDirEntry,
  type CommandDirectorySource,
  type CommandFsPort,
  discoverCommandsFromSources,
  parseCommandMarkdownSummary,
} from './data/commands.ts';
export { discoverCommandsWithFs } from './data/commands-pure.ts';
export { compactCommandInput } from './data/compact-command.ts';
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
  xdgConfigHome,
  xdgDataHome,
} from './data/helpers.ts';
export {
  type AdapterIntegrationHandlers,
  type AdapterIntegrationMethods,
  assertSafeIntegrationName,
  createAdapterIntegrationMethods,
  globalSkillsRoot,
  type IntegrationSkillDirs,
  inspectMcpTarget,
  inspectSkillTarget,
  installSkillTarget,
  type MutableConfigFs,
  type MutableConfigOptions,
  mcpEnvRecord,
  readMutableConfigObject,
  skillDirFor,
  skillFileFor,
  updateJsonConfigObject,
} from './data/integrations.ts';
export {
  mcpStatusesFromRecord,
  normalizeMcpStatus,
  parseJsonc,
  parseJsonOrJsonc,
  readJsonConfig,
  sanitizeMcpTarget,
  stripJsonc,
} from './data/mcp.ts';
export { applyModelWindows, withModelWindows } from './data/model-windows.ts';
export { uniqueModels } from './data/models-spec.ts';
export { joinPath } from './data/path.ts';
export { permissionModesFrom } from './data/permissions.ts';
export {
  isPureMarkupText,
  mediaPlaceholder,
  normalizeTranscriptEvent,
  normalizeTranscriptEvents,
  normalizeTranscriptText,
  normalizeTranscriptToolOutput,
  normalizeTranscriptUserText,
  replaceTranscriptMediaText,
  sanitizeTranscriptMedia,
  sanitizeTranscriptText,
  stripTranscriptLinePrefixes,
  stripTranscriptNoise,
  withNormalizedTranscriptEvents,
} from './data/transcript-normalize.ts';
export * from './spec.ts';
export {
  buildToolActivity,
  type ClassifiedTool,
  checklistFromItems,
  classifyTool,
  codeBlockFromInput,
  containsInlineMedia,
  DEFAULT_TOOL_FORMATS,
  DIFF_TEXT_KEYS,
  extractToolContent,
  NEW_TEXT_KEYS,
  normalizeToolEvent,
  normalizeToolEvents,
  normalizeToolHistoryBlock,
  OLD_TEXT_KEYS,
  operationForKind,
  PATH_KEYS,
  readableContentText,
  reconcileToolHistoryBlock,
  redactInlineBinary,
  subjectFromLocations,
  summarizeUnifiedDiff,
  type ToolChangeContext,
  type ToolClassifyInput,
  type ToolFieldKeys,
  type ToolNormalizerSpec,
  type ToolPayloadFormat,
  type ToolSubjectKeyAliases,
  toolFileChangesFromInput,
  toolFileChangesFromResult,
  unifiedDiffFor,
  WRITE_CONTENT_KEYS,
} from './tools/index.ts';
export { createEventQueue, type EventQueue } from './transport/event-queue.ts';
export {
  createJsonRpcPendingRegistry,
  type JsonRpcFailureInfo,
  type JsonRpcFailureKind,
  type JsonRpcPendingRegistry,
  type JsonRpcPendingRegistryOptions,
  type JsonRpcRequestWaitOptions,
} from './transport/json-rpc-registry.ts';
export {
  type CliExecResult,
  type CliRunner,
  type CoreCliRunnerOptions,
  createCoreCliRunner,
  type JsonRpcRequestOptions,
  type JsonRpcStdioOptions,
  type JsonRpcStdioTransport,
  readLfLines,
  startJsonRpcStdioTransport,
} from './transport/json-rpc-stdio.ts';
export {
  type CaptureProcessOptions,
  type CaptureProcessResult,
  captureProcess,
  type LineReaderHandle,
  type LineReaderOptions,
  type SpawnedStdioProcess,
  type StdioSpawnOptions,
  spawnOptionsFor,
  spawnStdioProcess,
  startLineReader,
  syncSpawnEnv,
} from './transport/stdio-process.ts';
