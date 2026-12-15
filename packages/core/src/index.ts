/**
 * `@dirijen/core` — interface B, the public entrypoint of the Dirijen Protocol.
 *
 * This is the ONLY path a client should import (a web UI, an IDE, your scripts,
 * an orchestrator). Wrapper authors import `@dirijen/core/adapter` instead.
 *
 * > One contract, one event stream, one session model, one transcript — whatever
 * > harness is underneath. Core knows no harness; wrappers do.
 *
 * No server, no listeners, no UI, no CLI. Client presentation and ergonomics live
 * in `@dirijen/web`, `@dirijen/cli`, or your own application.
 */

export type {
  AdapterInfo,
  AdapterSource,
  AgentAdapter,
  Attachment,
  AuthProfile,
  AuthState,
  Capabilities,
  McpServerSpec,
  Model,
  PermissionMode,
  ProbeResult,
  RunOptions,
} from './contract/adapter.ts';

// The consumer-facing types. Deliberately re-exported so a consumer never needs
// a deep import (rule R1, ch. 7 §7.4).
export type {
  AttentionFilter,
  CompactionOutcome,
  CreateSession,
  Decision,
  Dirijen,
  DirijenOptions,
  ForkOptions,
  LoginResult,
  Message,
  MessageOpts,
  PolicyIntent,
  Prompt,
  PromptOpts,
  Session,
  SessionFilter,
  Turn,
} from './contract/api.ts';
export type {
  Acceptance,
  AttentionCapabilities,
  AttentionKind,
  AttentionOption,
  AttentionOutcome,
  AttentionRequest,
} from './contract/attention.ts';
export { ATTENTION_KINDS, ATTENTION_OPTION_KINDS, toAttentionOptionKind } from './contract/attention.ts';
export type { Command, CommandInput } from './contract/commands.ts';
export { isCommandName } from './contract/commands.ts';
export type {
  AgentEvent,
  AgentEventType,
  DirijenEvent,
  EventFilter,
  PlanStep,
  QuotaWindow,
  RuntimeEvent,
  StreamItem,
  Usage,
} from './contract/events.ts';
export { AGENT_EVENT_TYPES } from './contract/events.ts';
export type {
  McpServerConnectionState,
  McpServerSource,
  McpServerStatus,
} from './contract/mcp.ts';
export { mergeMcpStatus } from './contract/mcp.ts';
export type {
  SqlDatabase,
  SqlDriver,
  SqlOpenOptions,
  SqlRunResult,
  SqlStatement,
} from './contract/sql.ts';
export type { HarnessState } from './contract/state.ts';
export { CONTRACT_VERSION } from './contract/version.ts';
export {
  createBunSqliteDriver,
  createDefaultSqlDriver,
  createNodeSqliteDriver,
  openSqlDatabase,
} from './core/sqlite-driver.ts';
export { project } from './core/transcript.ts';
export { type CanonicalPermissionModeId, PERMISSION_MODE_IDS } from './data/permissions.ts';
export { createDirijen, type DirijenRuntimeOptions } from './runtime.ts';
