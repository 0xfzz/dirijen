/**
 * Plugin session contributions (`agent:session` capability).
 *
 * A contributor adds MCP servers or environment variables to agent sessions. The host
 * composes core entries first and plugin entries after them, so a plugin can never replace
 * or shadow a core entry. The context a contributor sees holds no tokens or secrets.
 */

/** The only facts a contributor learns about a session. */
export interface AgentSessionContext {
  readonly sessionId: string;
  readonly adapterId: string;
  readonly cwd: string;
}

/** A narrow MCP server description; the host validates it before it reaches a harness. */
export interface AgentSessionMcpServer {
  readonly name: string;
  readonly transport: 'stdio' | 'http' | 'sse';
  /** `stdio` only. */
  readonly command?: string;
  readonly args?: readonly string[];
  readonly env?: Readonly<Record<string, string>>;
  /** `http` / `sse` only. */
  readonly url?: string;
}

export interface AgentSessionContributor {
  /** Extra MCP servers for this session, or nothing. */
  mcpServers?(ctx: AgentSessionContext): readonly AgentSessionMcpServer[] | undefined;
  /** Extra environment variables for this session, or nothing. Reserved names are dropped. */
  env?(ctx: AgentSessionContext): Readonly<Record<string, string>> | undefined;
}

/** Plugin-facing `ctx.agentSession` facade. */
export interface PluginAgentSessionAccess {
  /** Register a contributor; the returned function removes it. Disposal also runs on disable/reload/stop. */
  register(contributor: AgentSessionContributor): () => void;
}

export const AGENT_SESSION_MAX_MCP_SERVERS = 8;
export const AGENT_SESSION_MAX_ENV_VARS = 32;
export const AGENT_SESSION_MAX_ENV_VALUE_CHARS = 4096;
export const AGENT_SESSION_RESERVED_ENV_PREFIX = 'DIRIJEN_';
