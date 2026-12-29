/**
 * Public types and constants for plugin agent tools.
 *
 * Split from `agent-tools.ts` so the JSON-schema, state, and registry modules
 * stay small while `agent-tools.ts` preserves the public export surface.
 */
import type { PluginKvScope } from '../contracts/plugins.ts';
import type { PluginScopedLogger } from './context.ts';

export const AGENT_TOOL_DEFAULT_TIMEOUT_MS = 30_000;
export const AGENT_TOOL_MAX_TIMEOUT_MS = 120_000;
export const AGENT_TOOL_MAX_QUEUED_PER_PLUGIN = 16;
export const AGENT_TOOL_MAX_RESULT_BYTES = 256 * 1024;
export const AGENT_TOOL_MAX_GUIDE_BYTES = 64 * 1024;
export const AGENT_TOOL_MAX_SCHEMA_DEPTH = 16;
export const AGENT_TOOL_MAX_SCHEMA_NODES = 256;
export const AGENT_TOOL_MAX_VALUE_DEPTH = 32;
export const AGENT_TOOL_MAX_VALUE_NODES = 10_000;
export const AGENT_TOOL_NAME_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
export const PLUGIN_ID_RE = /^[a-z0-9][a-z0-9-]*$/;
export const MAX_VALIDATION_ERRORS = 20;

export type AgentToolJsonType = 'object' | 'string' | 'number' | 'integer' | 'boolean' | 'array' | 'null';

export const AGENT_TOOL_JSON_TYPES: readonly AgentToolJsonType[] = [
  'object',
  'string',
  'number',
  'integer',
  'boolean',
  'array',
  'null',
];
export const AGENT_TOOL_JSON_TYPE_SET: ReadonlySet<string> = new Set(AGENT_TOOL_JSON_TYPES);

/** Supported JSON Schema subset. Unsupported keywords are rejected safely. */
export interface AgentToolJsonSchema {
  readonly type?: AgentToolJsonType | readonly AgentToolJsonType[];
  readonly properties?: Readonly<Record<string, AgentToolJsonSchema>>;
  readonly required?: readonly string[];
  readonly additionalProperties?: boolean | AgentToolJsonSchema;
  readonly items?: AgentToolJsonSchema;
  readonly enum?: readonly unknown[];
  readonly minimum?: number;
  readonly maximum?: number;
  readonly minLength?: number;
  readonly maxLength?: number;
  readonly minItems?: number;
  readonly maxItems?: number;
  readonly title?: string;
  readonly description?: string;
  readonly default?: unknown;
}

export interface AgentToolSchemaCheck {
  readonly ok: boolean;
  readonly issues: readonly string[];
}

export interface AgentToolValidationResult {
  readonly ok: boolean;
  readonly errors: readonly string[];
}

export interface AgentToolGuideMetadata {
  readonly title?: string;
  readonly description?: string;
  readonly summary?: string;
}

export interface PluginAgentToolSpec {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: AgentToolJsonSchema;
  readonly readOnly?: boolean;
  /**
   * Whether a write deletes or overwrites data. Defaults to true for any tool that is not
   * `readOnly`, so a plugin must opt in to being safe. Only non-destructive tools can run
   * from "Auto" mode without an `@plugin:` mention.
   */
  readonly destructive?: boolean;
  readonly timeoutMs?: number;
}

export type AgentToolStateScopeName = 'global' | 'workspace' | 'session';
export const AGENT_TOOL_STATE_SCOPES: readonly AgentToolStateScopeName[] = ['global', 'workspace', 'session'];

/** Scope-bound KV view handed to a tool handler. */
export interface AgentToolStateScope {
  readonly scope: AgentToolStateScopeName;
  readonly scopeKey: PluginKvScope;
  readonly readOnly: boolean;
  get(key: string): unknown;
  set(key: string, value: unknown): void;
  delete(key: string): boolean;
  keys(): readonly string[];
  all(): Record<string, unknown>;
}

export interface AgentToolState {
  readonly global: AgentToolStateScope;
  readonly workspace?: AgentToolStateScope;
  readonly session: AgentToolStateScope;
}

/** Host port behind {@link createAgentToolState}; every call carries the owning plugin id and full scope key. */
export interface AgentToolStateBackend {
  get(pluginId: string, scope: PluginKvScope, key: string): unknown;
  set(pluginId: string, scope: PluginKvScope, key: string, value: unknown): void;
  delete(pluginId: string, scope: PluginKvScope, key: string): boolean;
  keys(pluginId: string, scope: PluginKvScope): readonly string[];
  all(pluginId: string, scope: PluginKvScope): Record<string, unknown>;
}

export interface AgentToolHandlerContext {
  readonly pluginId: string;
  readonly toolName: string;
  readonly sessionId: string;
  readonly workspaceId?: string;
  readonly cwd: string;
  readonly callId: string;
  readonly settings: unknown;
  readonly log: PluginScopedLogger;
  readonly signal: AbortSignal;
  readonly state: AgentToolState;
}

export type AgentToolHandler = (
  args: unknown,
  context: AgentToolHandlerContext,
) => unknown | Promise<unknown>;

/** Plugin-facing `ctx.agentTools` facade. */
export interface PluginAgentToolsAccess {
  registerTool<TArgs = unknown, TResult = unknown>(
    spec: PluginAgentToolSpec,
    handler: (args: TArgs, context: AgentToolHandlerContext) => TResult | Promise<TResult>,
  ): () => void;
  registerGuide(markdown: string, metadata?: AgentToolGuideMetadata): () => void;
}

/** Public immutable tool descriptor (no handler exposed). */
export interface AgentToolDescriptor {
  readonly id: string;
  readonly pluginId: string;
  readonly name: string;
  readonly description: string;
  readonly inputSchema: AgentToolJsonSchema;
  readonly readOnly: boolean;
  /** Effective flag: false for read-only tools, else the declared value (default true). */
  readonly destructive: boolean;
  readonly timeoutMs: number;
}

export interface RegisteredAgentTool extends AgentToolDescriptor {
  readonly generation: number;
  readonly handler: AgentToolHandler;
}

export interface AgentToolGuide {
  readonly pluginId: string;
  readonly markdown: string;
  readonly metadata?: AgentToolGuideMetadata;
}

export interface RegisteredAgentGuide extends AgentToolGuide {
  readonly generation: number;
}

export interface AgentToolPluginSnapshot {
  readonly pluginId: string;
  readonly generation: number;
  readonly tools: readonly AgentToolDescriptor[];
  readonly guide: AgentToolGuide | null;
}

export interface AgentToolRegistry {
  beginGeneration(pluginId: string): number;
  endGeneration(pluginId: string): void;
  currentGeneration(pluginId: string): number | undefined;
  isGenerationActive(pluginId: string, generation: number): boolean;
  registerTool(
    pluginId: string,
    generation: number,
    spec: PluginAgentToolSpec,
    handler: AgentToolHandler,
  ): () => void;
  registerGuide(
    pluginId: string,
    generation: number,
    markdown: string,
    metadata?: AgentToolGuideMetadata,
  ): () => void;
  getTool(pluginId: string, name: string): RegisteredAgentTool | undefined;
  getToolByCanonicalId(canonicalId: string): RegisteredAgentTool | undefined;
  getGuide(pluginId: string): RegisteredAgentGuide | undefined;
  snapshotPlugin(pluginId: string): AgentToolPluginSnapshot | undefined;
  snapshot(): readonly AgentToolPluginSnapshot[];
}

export interface AgentToolStateOptions {
  readonly pluginId: string;
  readonly sessionId: string;
  readonly workspaceId?: string;
  readonly readOnly: boolean;
  readonly backend: AgentToolStateBackend;
}
