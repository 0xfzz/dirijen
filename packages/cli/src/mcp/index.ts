/**
 * `dirijen mcp` entrypoint: one session-scoped stdio MCP server exposing
 * coordination (`agent_*`), recall (`recall_*`), plugin (`plugin_*`), and
 * fallback skill/guide tools plus the SEP-2640 Skills extension.
 *
 * Fails closed when `DIRIJEN_SESSION_ID` or `DIRIJEN_STATE_DIR` is missing:
 * `createDirijenMcpServer` exposes no tools/resources, and
 * `runDirijenMcpServer` writes a concise stderr error and exits cleanly without
 * reading stdin.
 */
import type { AgentAdapter } from '@dirijen/protocol';
import type { SkillRegistry, SkillRenderContext } from '@dirijen/runtime';
import { createAgentTools } from './agent.ts';
import {
  type BridgeFetch,
  createBridgeClientFromEnv,
  evaluateMcpEnv,
  type McpEnvGate,
} from './bridge-client.ts';
import { createGuideTool } from './guide.ts';
import { createPluginTools } from './plugin.ts';
import { createRecallToolset, type RecallDirijenPort } from './recall.ts';
import { createMcpServer, type McpServer, runMcpStdio, type StdioStreams } from './server.ts';
import {
  createSkillsProvider,
  createSkillsService,
  type SkillsProvider,
  skillLoadRegisteredTool,
} from './skills.ts';

export interface DirijenMcpAgentOptions {
  readonly defaultWaitTimeoutMs?: number;
  readonly maxWaitTimeoutMs?: number;
}

export interface CreateDirijenMcpServerOptions {
  /** Environment used for the session gate and bridge config (defaults to `process.env`). */
  readonly env?: Readonly<Record<string, string | undefined>>;
  /** Injectable fetch for bridge tests/embedding. */
  readonly fetch?: BridgeFetch;
  /** Injected read-only recall runtime (tests/embedding). */
  readonly dirijen?: RecallDirijenPort;
  /** Lazy adapter loader for native-history recall of imported/adopted sessions. */
  readonly loadAdapters?: () => Promise<readonly AgentAdapter[]>;
  /** Alternate bundled skill registry (tests/embedding). */
  readonly skillRegistry?: SkillRegistry;
  /** Alternate skills provider (tests/embedding). */
  readonly skillsProvider?: SkillsProvider;
  /** Live render context for skill serving (session/cwd/run context). */
  readonly skillContext?: SkillRenderContext;
  readonly closeInjectedRuntime?: boolean;
  readonly maxOutputBytes?: number;
  /** Maximum UTF-8 bytes accepted in one JSON-RPC frame. Default 1 MiB. */
  readonly maxFrameBytes?: number;
  readonly serverName?: string;
  readonly agentOptions?: DirijenMcpAgentOptions;
}

export interface RunDirijenMcpServerOptions extends CreateDirijenMcpServerOptions {
  readonly streams?: StdioStreams;
  readonly signal?: AbortSignal;
  /** Maximum concurrently executing stdio requests. Default 8. */
  readonly maxConcurrentRequests?: number;
  /** Maximum stdio requests queued behind active execution. Default 32. */
  readonly maxPendingRequests?: number;
  /** stderr sink for the fail-closed gate notice (defaults to process.stderr). */
  readonly stderr?: (text: string) => void;
}

/** Build the full `dirijen mcp` server for one session environment. No I/O starts yet. */
export function createDirijenMcpServer(options: CreateDirijenMcpServerOptions = {}): McpServer {
  const env = options.env ?? process.env;
  const gate: McpEnvGate = evaluateMcpEnv(env);
  if (!gate.ok) {
    return createMcpServer({
      ...(options.serverName !== undefined ? { serverName: options.serverName } : {}),
      ...(options.maxOutputBytes !== undefined ? { maxOutputBytes: options.maxOutputBytes } : {}),
      ...(options.maxFrameBytes !== undefined ? { maxFrameBytes: options.maxFrameBytes } : {}),
      tools: [],
    });
  }
  const config = gate.config;
  const bridge = createBridgeClientFromEnv(env, {
    ...(options.fetch !== undefined ? { fetch: options.fetch } : {}),
  });
  const skillsProvider =
    options.skillsProvider ??
    createSkillsProvider({
      bridge,
      ...(options.skillRegistry !== undefined ? { registry: options.skillRegistry } : {}),
      sessionId: config.sessionId,
      ...(options.skillContext !== undefined ? { context: options.skillContext } : {}),
    });
  const skills = createSkillsService(skillsProvider);
  const recall = createRecallToolset({
    ...(options.dirijen !== undefined ? { dirijen: options.dirijen } : { stateDir: config.stateDir }),
    ...(options.loadAdapters !== undefined ? { loadAdapters: options.loadAdapters } : {}),
    ...(options.closeInjectedRuntime !== undefined
      ? { closeInjectedRuntime: options.closeInjectedRuntime }
      : {}),
  });
  const agentTools = createAgentTools({
    bridge,
    ...(options.agentOptions ?? {}),
  });
  const registered = [
    ...recall.tools,
    ...agentTools,
    ...createPluginTools({ bridge }),
    createGuideTool({ skills }),
    skillLoadRegisteredTool(skills),
  ];
  return createMcpServer({
    ...(options.serverName !== undefined ? { serverName: options.serverName } : {}),
    ...(options.maxOutputBytes !== undefined ? { maxOutputBytes: options.maxOutputBytes } : {}),
    ...(options.maxFrameBytes !== undefined ? { maxFrameBytes: options.maxFrameBytes } : {}),
    tools: registered,
    skills,
    onClose: async () => {
      await recall.close();
    },
  });
}

/** Run the session-scoped MCP stdio server until input ends; always closes runtime. */
export async function runDirijenMcpServer(options: RunDirijenMcpServerOptions = {}): Promise<number> {
  const writeStderr = options.stderr ?? ((text: string) => process.stderr.write(text));
  const env = options.env ?? process.env;
  const gate = evaluateMcpEnv(env);
  if (!gate.ok) {
    writeStderr(`dirijen mcp: ${gate.message}\n`);
    return 1;
  }
  const server = createDirijenMcpServer({ ...options, env });
  try {
    await runMcpStdio(server, {
      ...(options.streams !== undefined ? { streams: options.streams } : {}),
      ...(options.signal !== undefined ? { signal: options.signal } : {}),
      ...(options.maxFrameBytes !== undefined ? { maxFrameBytes: options.maxFrameBytes } : {}),
      ...(options.maxConcurrentRequests !== undefined
        ? { maxConcurrentRequests: options.maxConcurrentRequests }
        : {}),
      ...(options.maxPendingRequests !== undefined ? { maxPendingRequests: options.maxPendingRequests } : {}),
    });
    return 0;
  } finally {
    await server.close();
  }
}

export interface InvokeDirijenMcpServerOptions extends RunDirijenMcpServerOptions {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly stderr: (text: string) => void;
}

/**
 * Thin CLI wiring helper: `dirijen mcp` handlers call this with `ctx.env` and
 * `ctx.stderr`. Fails closed without reading stdin when session env is absent.
 */
export async function invokeDirijenMcpServer(options: InvokeDirijenMcpServerOptions): Promise<number> {
  return runDirijenMcpServer(options);
}

export {
  type BridgeClient,
  type BridgeFetch,
  type BridgeFetchInit,
  type BridgeFetchResponse,
  createBridgeClientFromEnv,
  evaluateMcpEnv,
  type McpEnvGate,
  type McpSessionConfig,
} from './bridge-client.ts';
export {
  BROKER_METHOD_BINDINGS,
  BROKER_METHODS,
  buildInputSchema,
  catalogDeclaresForbiddenKey,
  FORBIDDEN_OVERRIDE_KEYS,
  INTERNAL_BROKER_METHODS,
  LOCAL_TOOL_CLI_BINDINGS,
  MCP_TOOL_SPECS,
  toolSpecFor,
  validateToolArguments,
} from './operations.ts';
export * from './protocol.ts';
export {
  createRecallToolset,
  type RecallDirijenPort,
  type RecallSessionSummary,
} from './recall.ts';
export {
  createMcpServer,
  DEFAULT_MCP_MAX_CONCURRENT_REQUESTS,
  DEFAULT_MCP_MAX_FRAME_BYTES,
  DEFAULT_MCP_MAX_PENDING_REQUESTS,
  type McpServer,
  type RegisteredMcpTool,
  type RunStdioOptions,
  runMcpStdio,
  type StdioStreams,
} from './server.ts';
export {
  createSkillsProvider,
  createSkillsService,
  type SkillEntry,
  type SkillsProvider,
  type SkillsService,
  skillListResult,
  toSkillEntry,
} from './skills.ts';
