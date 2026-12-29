/**
 * Shared contracts and internal task shapes for the host plugin agent-tool
 * dispatcher (`plugin_guide` / `plugin_execute`).
 */
import type { DirijenPluginManifest, PluginAgentManifest } from '@dirijen/web-sdk';
import type {
  AgentToolGuideMetadata,
  AgentToolJsonSchema,
  AgentToolRegistry,
  AgentToolStateScopeName,
  PluginScopedDb,
  PluginSnapshot,
  ServerHookPipeline,
} from '@dirijen/web-sdk/server';
import type { LogBuffer } from '../log-buffer.ts';
import type { PluginAutoModeStore } from '../plugins/auto-modes.ts';
import type { PluginEventBus } from '../plugins/events.ts';
import type { PluginExecutionGrantStore } from './plugin-execution-grants.ts';

export interface PluginAgentToolError {
  readonly code: string;
  readonly message: string;
  readonly nextStep?: string | undefined;
}

export interface PluginGuideRequest {
  readonly plugin?: string;
  /** Optional caller hints supplied by the bridge; guide listing is lifecycle-scoped. */
  readonly sessionId?: string;
  readonly cwd?: string;
}

export interface PluginGuideToolSummary {
  readonly name: string;
  readonly description: string;
  readonly readOnly: boolean;
  /** Effective flag: false for read-only tools; a write defaults to true. */
  readonly destructive: boolean;
}

export interface PluginGuideToolDescriptor extends PluginGuideToolSummary {
  readonly id: string;
  readonly inputSchema: AgentToolJsonSchema;
  readonly timeoutMs: number;
}

export interface PluginGuideSettingSummary {
  readonly name: string;
  readonly type: string;
  readonly title?: string;
  readonly description?: string;
}

export interface PluginGuideSummary {
  readonly id: string;
  readonly displayName: string;
  readonly description?: string;
  readonly summary?: string;
  readonly toolNames: readonly string[];
  readonly tools: readonly PluginGuideToolSummary[];
  readonly stateScopes: readonly AgentToolStateScopeName[];
  readonly readOnly: boolean;
  readonly destructive: boolean;
  readonly hasGuide: boolean;
  /** The manifest `agent` block, when the plugin declares one. */
  readonly agent?: PluginAgentManifest;
}

export interface PluginGuideDetail extends Omit<PluginGuideSummary, 'tools'> {
  readonly tools: readonly PluginGuideToolDescriptor[];
  readonly guide: string | null;
  readonly guideMetadata?: AgentToolGuideMetadata;
  readonly settings: readonly PluginGuideSettingSummary[];
}

export type PluginGuideResponse =
  | { readonly ok: true; readonly plugins: readonly PluginGuideSummary[] }
  | { readonly ok: true; readonly plugin: PluginGuideDetail }
  | { readonly ok: false; readonly error: PluginAgentToolError };

export interface PluginExecuteRequest {
  readonly plugin?: string;
  readonly tool: string;
  readonly args?: unknown;
  readonly sessionId: string;
  readonly workspaceId?: string;
  readonly cwd?: string;
  readonly callId?: string;
  readonly signal?: AbortSignal;
}

export interface PluginExecuteSuccess {
  readonly ok: true;
  readonly pluginId: string;
  readonly toolName: string;
  readonly canonicalId: string;
  readonly callId: string;
  readonly result: unknown;
  readonly durationMs: number;
}

export interface PluginExecuteFailure {
  readonly ok: false;
  readonly error: PluginAgentToolError;
  readonly pluginId?: string;
  readonly toolName?: string;
  readonly canonicalId?: string;
  readonly callId?: string;
}

export type PluginExecuteResponse = PluginExecuteSuccess | PluginExecuteFailure;

export interface PluginAgentToolDispatcher {
  /** Fail-closed per-session execution grants populated from composer mentions. */
  readonly grantStore: PluginExecutionGrantStore;
  /** Saved Auto modes, when the host supports them. */
  readonly autoModes?: PluginAutoModeStore;
  guide(request: PluginGuideRequest): Promise<PluginGuideResponse>;
  execute(request: PluginExecuteRequest): Promise<PluginExecuteResponse>;
  /** Reject queued/active calls for a plugin whose generation was retired (disable/reload/stop). */
  cancelPluginCalls(pluginId: string, reason?: string): void;
}

export interface PluginAgentToolDispatcherDeps {
  readonly registry: AgentToolRegistry;
  readonly hooks: ServerHookPipeline;
  readonly logBuffer: LogBuffer;
  readonly events: PluginEventBus;
  readonly grantStore?: PluginExecutionGrantStore;
  readonly autoModes?: PluginAutoModeStore;
  readonly listPlugins: () => readonly PluginSnapshot[];
  readonly getPluginManifest: (pluginId: string) => DirijenPluginManifest;
  readonly getPluginSettings: (pluginId: string) => unknown;
  readonly scopedDb: (pluginId: string) => PluginScopedDb;
  readonly defaultCwd: string;
  readonly now?: () => number;
}

export type RegisteredToolEntry = NonNullable<ReturnType<AgentToolRegistry['getTool']>>;

export interface RegisteredToolRef {
  readonly pluginId: string;
  readonly toolName: string;
  readonly canonicalId: string;
  readonly generation: number;
  readonly entry: RegisteredToolEntry;
}

export interface ExecuteTask {
  readonly pluginId: string;
  readonly toolName: string;
  readonly canonicalId: string;
  readonly generation: number;
  readonly entry: RegisteredToolEntry;
  readonly sessionId: string;
  readonly workspaceId: string | undefined;
  readonly cwd: string;
  readonly callId: string;
  args: unknown;
  argsForAudit: unknown;
  readonly controller: AbortController;
  readonly resolve: (response: PluginExecuteResponse) => void;
  completed: boolean;
  released: boolean;
  started: boolean;
  handlerStarted: boolean;
  startedAt: number;
  durationMs: number;
  timer: ReturnType<typeof setTimeout> | undefined;
  externalSignal: AbortSignal | undefined;
  externalAbortListener: (() => void) | undefined;
  lastError: PluginAgentToolError | undefined;
}

export interface QueueState {
  active: ExecuteTask | null;
  readonly queue: ExecuteTask[];
}

export interface ExecutionContext {
  readonly pluginId?: string;
  readonly toolName?: string;
  readonly callId?: string;
}

export interface ExecutionContextStore {
  run<R>(value: ExecutionContext, fn: () => R): R;
  getStore(): ExecutionContext | undefined;
}
