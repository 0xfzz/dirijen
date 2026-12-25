/**
 * `@dirijen/adapter-pi` — wraps Pi (`pi --mode rpc`) for the Dirijen Protocol.
 */
import {
  type AdapterLaunchOptions,
  type AgentAdapter,
  normalizeLaunchEnv,
  withLaunchEnv,
} from '@dirijen/protocol/adapter';
import { PI_DESCRIPTOR } from './descriptor.ts';
import { createPiAdapter, PI_RPC_ARGV } from './pi.ts';

export { PI_DESCRIPTOR } from './descriptor.ts';
export { createPiAdapter, PI_RPC_ARGV, type PiAdapterOptions } from './pi.ts';
export {
  classifyFailure,
  createPiEventState,
  eventsFromPiRecord,
  type PiEventState,
  piToolFormats,
  piTools,
  toolKindFor,
} from './pi-events.ts';
export { foldPiTranscript, readPiHistory } from './pi-history.ts';
export { isPiProjectTrusted, listPiMcpServers } from './pi-mcp.ts';
export {
  describePiSessionHead,
  encodePiSessionDir,
  listPiSessions,
  piAgentDir,
  piSessionsRoot,
} from './pi-sessions.ts';
export { uiNoticeEvents, uiRequestDraft, uiResponseFor } from './pi-ui.ts';

export interface PiLaunchOptions extends AdapterLaunchOptions {
  /** Optional `PI_CODING_AGENT_DIR` path to isolate Pi auth and settings. */
  agentDir?: string;
  /** Optional `PI_CODING_AGENT_SESSION_DIR` path to isolate Pi sessions. */
  sessionDir?: string;
  /** Optional provider id for `pi auth login <provider>`. */
  loginProvider?: string;
}

/** BYOH factory: one adapter, configured by the host's launch settings. */
export function createAdapter(options: PiLaunchOptions = {}): AgentAdapter {
  const argv = [
    options.binary ?? PI_RPC_ARGV[0] ?? PI_DESCRIPTOR.binary,
    ...PI_RPC_ARGV.slice(1),
    ...(options.extraArgs ?? []),
  ];
  const adapter = createPiAdapter({
    argv,
    ...(options.ctx ? { ctx: options.ctx } : {}),
    ...(options.loginProvider ? { loginProvider: options.loginProvider } : {}),
  });
  const baseEnv = normalizeLaunchEnv(options.env) ?? {};
  const env: Record<string, string> = { ...baseEnv };
  if (options.agentDir?.trim()) env[PI_DESCRIPTOR.env.agentDir] = options.agentDir.trim();
  if (options.sessionDir?.trim()) env[PI_DESCRIPTOR.env.sessionDir] = options.sessionDir.trim();
  return withLaunchEnv(adapter, Object.keys(env).length > 0 ? env : undefined);
}

export default createAdapter();
