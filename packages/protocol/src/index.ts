/**
 * `@dirijen/protocol` — the pure contract entrypoint.
 *
 * This is the ONLY path a client should import (a web UI, an IDE, your scripts,
 * an orchestrator). Wrapper authors import `@dirijen/protocol/adapter` instead.
 *
 * > One contract, one event stream, one session model, one transcript — whatever
 * > harness is underneath. The protocol knows no harness; wrappers do.
 *
 * Zero I/O, zero state, zero dependencies: types, constants, branded-id guards,
 * typed errors, and pure helpers only. Concrete OS/SQLite bindings live in
 * `@dirijen/platform`, and the execution engine lives in `@dirijen/runtime`.
 */

export type {
  AdapterInfo,
  AdapterSource,
  AgentAdapter,
  AgentSession,
  Attachment,
  AttentionBinding,
  AttentionRequestDraft,
  AuthMode,
  AuthProfile,
  AuthState,
  Capabilities,
  EffortLevel,
  McpServerSpec,
  Model,
  NativeHistoryPage,
  NativeHistoryRequest,
  NativeSessionInfo,
  PermissionMode,
  ProbeResult,
  RunOptions,
  SessionLaunch,
  UsageProfile,
} from './contract/adapter.ts';

// The consumer-facing types. Deliberately re-exported so a consumer never needs
// a deep import (rule R1, ch. 7 §7.4).
export type {
  AdapterId,
  AgentId,
  AttentionFilter,
  CompactionOutcome,
  CreateSession,
  Decision,
  Dirijen,
  DirijenOptions,
  DirijenReadOnly,
  ForkOptions,
  LoginResult,
  Message,
  MessageOpts,
  PolicyIntent,
  Prompt,
  PromptOpts,
  RequestId,
  Session,
  SessionFilter,
  SessionId,
  TaskId,
  Turn,
  TurnId,
} from './contract/api.ts';
export type {
  Acceptance,
  AttentionCapabilities,
  AttentionKind,
  AttentionOption,
  AttentionOptionKind,
  AttentionOutcome,
  AttentionOutcomeType,
  AttentionPolicy,
  AttentionRequest,
  OnNoAnswer,
  PendingAttention,
  Question,
} from './contract/attention.ts';
export {
  ATTENTION_KINDS,
  ATTENTION_OPTION_KINDS,
  ATTENTION_OUTCOMES,
  ON_NO_ANSWER_VALUES,
  toAttentionOptionKind,
} from './contract/attention.ts';
export type { Command, CommandInput } from './contract/commands.ts';
export { isCommandName, validCommands } from './contract/commands.ts';
export type {
  AdapterCtx,
  ByteStream,
  Child,
  CtxOptions,
  FetchInit,
  FetchLike,
  FetchResponse,
  ProcessSignal,
  SpawnOpts,
} from './contract/ctx.ts';
export { withSyncedPwd } from './contract/ctx.ts';
export type {
  AgentEvent,
  AgentEventType,
  AgentIdEvent,
  AgentIdEventType,
  ConfigOption,
  DeltaStreamItem,
  DirijenEvent,
  EventFilter,
  FailureClass,
  PlanStep,
  QuotaWindow,
  RuntimeEvent,
  RuntimeEventType,
  StreamItem,
  ToolKind,
  ToolLocation,
  ToolStatus,
  Usage,
} from './contract/events.ts';
export {
  AGENT_EVENT_TYPES,
  AGENT_ID_EVENT_TYPES,
  carriesAgentId,
  isAgentIdEventType,
  isDeltaStreamItem,
  isSameDeltaBlock,
  TOOL_KINDS,
  toDirijenEvent,
} from './contract/events.ts';
export type {
  CpOptions,
  FileEncoding,
  FileEntry,
  FileHandlePort,
  FileStat,
  FileSystem,
  MkdirOptions,
  RmOptions,
  WriteFileOptions,
} from './contract/fs.ts';
export type {
  IntegrationInspectOptions,
  IntegrationInstallOptions,
  IntegrationKind,
  IntegrationStatus,
  IntegrationTarget,
} from './contract/integrations.ts';
export type {
  McpServerConnectionState,
  McpServerSource,
  McpServerStatus,
} from './contract/mcp.ts';
export { mergeMcpStatus } from './contract/mcp.ts';
export type { Block, MessageRole } from './contract/message.ts';
export * from './contract/primitives.ts';
export type {
  MessageRecall,
  PointerResolution,
  PromptContextReference,
  PromptRecallOption,
  RecallAppliedEvent,
  RecallCandidate,
  RecallConfig,
  RecallPreview,
  RecallPreviewCandidate,
  RecallProvider,
  RecallProviderContext,
  RecallRanker,
  RecallReference,
  RecallScope,
  RecallSkippedEvent,
  RecallSource,
  RecallStats,
  SessionDigest,
  SessionDigestOpts,
  SessionSearchHit,
  SessionSearchQuery,
  SessionSnippet,
  SessionView,
  SessionViewChunk,
  SessionViewKind,
  SessionViewOptions,
  ViewPointer,
} from './contract/recall.ts';
export type { HarnessState, ReportedState } from './contract/state.ts';
export {
  HARNESS_STATES,
  isHarnessState,
  isReportedState,
  REPORTED_STATES,
} from './contract/state.ts';
export type {
  McpToolNameParts,
  ToolActivity,
  ToolActivityInput,
  ToolCallBlockLike,
  ToolChecklistItem,
  ToolChecklistStatus,
  ToolContent,
  ToolContentInput,
  ToolDiffLike,
  ToolFact,
  ToolFileChange,
  ToolMediaInput,
  ToolMediaRef,
  ToolOperation,
  ToolSubject,
} from './contract/tool.ts';
export {
  ensureToolActivity,
  finalizeToolBlockActivity,
  foldDiffIntoToolBlock,
  formatMcpToolName,
  isMcpToolName,
  isMeaningfulToolValue,
  mergeToolActivity,
  mergeToolCallBlock,
  parseMcpToolName,
  TOOL_OPERATIONS,
} from './contract/tool.ts';
export type { ContractVersion } from './contract/version.ts';
export { CONTRACT_VERSION } from './contract/version.ts';
export {
  AdapterInvalidError,
  AdapterNotFoundError,
  AttentionInvalidError,
  assert,
  assertNever,
  ContractMismatchError,
  DirijenError,
  type DirijenErrorCode,
  errorMessage,
  InvalidStateError,
  ModelError,
  never,
  PolicyRequiredError,
  SessionNotFoundError,
  StateLockedError,
  toError,
} from './errors.ts';
export {
  asAdapterId,
  asAgentId,
  asRequestId,
  asSessionId,
  asTaskId,
  asTurnId,
  isAdapterId,
  isAgentId,
  isRequestId,
  isSessionId,
  isTaskId,
  isTurnId,
} from './ids.ts';
export { type CanonicalPermissionModeId, PERMISSION_MODE_IDS } from './permissions.ts';
export { escapeRegex, fnv1a32, fnv1a32Hex, isRecord, parseJson } from './pure.ts';
