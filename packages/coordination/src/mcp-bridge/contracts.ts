/**
 * Shared contracts for the loopback MCP tool bridge.
 *
 * These shapes are deliberately transport-neutral so the CLI MCP client,
 * `@dirijen/web` plugin dispatcher, and embedding hosts can share the wire
 * shape without importing each other.
 */
import type { RenderedSkill, SkillRenderContext, SkillResourceRead, SkillSummary } from '@dirijen/runtime';

export interface McpToolError {
  readonly code: string;
  readonly message: string;
  readonly nextStep?: string;
  readonly requiredTool?: string;
  readonly skillUri?: string;
}

export type McpToolResult<T = unknown> =
  | { readonly ok: true; readonly result: T }
  | { readonly ok: false; readonly error: McpToolError };

export type McpToolErrorResult = Extract<McpToolResult<unknown>, { readonly ok: false }>;

/** Bearer-authenticated POST /v1/agent JSON body. */
export interface AgentBridgeRequest {
  readonly method: string;
  readonly params: Readonly<Record<string, unknown>>;
}

export interface AgentDispatchInput {
  readonly sessionId: string;
  readonly method: string;
  readonly params: Readonly<Record<string, unknown>>;
  readonly signal?: AbortSignal;
}

export interface AgentDispatchPort {
  dispatch(input: AgentDispatchInput): Promise<McpToolResult<unknown>>;
}

/**
 * Live skill-context dispatch. `list/get/read` receive the authenticated
 * session id plus optional narrowing hints; implementations must overlay live
 * session/run identity over caller hints and never persist rendered text.
 */
export interface SkillContextPort {
  /** Synchronous live context snapshot (used by the runtime preload seam). */
  readonly contextFor?: (sessionId: string) => SkillRenderContext;
  list(sessionId: string, hints?: SkillRenderContext): Promise<readonly SkillSummary[]>;
  get(sessionId: string, name: string, hints?: SkillRenderContext): Promise<RenderedSkill | undefined>;
  read(sessionId: string, uri: string, hints?: SkillRenderContext): Promise<SkillResourceRead | undefined>;
}

export type SkillBridgeAction = 'list' | 'get' | 'read';

export interface SkillBridgeRequest {
  readonly action: SkillBridgeAction;
  readonly name?: string;
  readonly uri?: string;
  readonly context?: SkillRenderContext;
}

export interface PluginGuideInput {
  readonly plugin?: string;
  readonly sessionId: string;
  readonly cwd?: string;
}

export interface PluginExecuteInput {
  readonly plugin?: string;
  readonly tool: string;
  readonly args?: Record<string, unknown>;
  readonly sessionId: string;
  readonly workspaceId?: string;
  readonly cwd?: string;
  readonly signal?: AbortSignal;
}

/**
 * Optional host-provided plugin tool port (`@dirijen/web` injects its
 * `agent:tools` dispatcher here). Hosts without plugins omit it and the bridge
 * answers `PLUGINS_UNAVAILABLE`.
 */
export interface PluginDispatchPort {
  /** `plugin_guide({plugin?})`: list active tools or read one plugin guide. */
  guide(input: PluginGuideInput): Promise<unknown>;
  /** `plugin_execute({plugin?, tool, args?})`: invoke one active plugin tool. */
  execute(input: PluginExecuteInput): Promise<unknown>;
}

export interface McpBridge {
  /** Loopback base URL, e.g. `http://127.0.0.1:<port>`. */
  readonly url: string;
  readonly host: string;
  readonly port: number;
  /** Live skill-context port used by this bridge (and surface preload). */
  readonly skillContext: SkillContextPort;
  /** Mint (or return the existing) opaque per-session bearer token. */
  issueToken(sessionId: string): string;
  /** Invalidate a session's token; in-flight requests keep their snapshot. */
  revokeSession(sessionId: string): void;
  /** Invalidate every session token (host shutdown). */
  revokeAll(): void;
  /** Revoke all tokens and close the listener. Idempotent. */
  close(): Promise<void>;
}

export const MCP_BRIDGE_DEFAULT_MAX_BODY_BYTES = 256 * 1024;
export const MCP_BRIDGE_DEFAULT_WAIT_TIMEOUT_MS = 30_000;
export const MCP_BRIDGE_MAX_WAIT_TIMEOUT_MS = 60_000;

export const MCP_BRIDGE_ENV_KEYS = {
  sessionId: 'DIRIJEN_SESSION_ID',
  stateDir: 'DIRIJEN_STATE_DIR',
  bridgeUrl: 'DIRIJEN_MCP_BRIDGE_URL',
  token: 'DIRIJEN_MCP_TOKEN',
} as const;

export const MCP_BRIDGE_ROUTES = {
  health: '/health',
  agent: '/v1/agent',
  skills: '/v1/skills',
  plugin: '/v1/plugin',
} as const;
