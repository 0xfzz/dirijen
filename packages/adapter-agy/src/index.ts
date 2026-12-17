/**
 * `@dirijen/adapter-agy` — wraps Antigravity (`agy`) for the Dirijen Protocol.
 *
 * `agy` is driven over ACP. That is this wrapper's choice, made with the
 * `@dirijen/acp` toolkit; core does not know ACP exists. Pass the adapter to
 * `createDirijen({ adapters: [createAgyAdapter()] })`, or load it from the CLI
 * with `--adapter @dirijen/adapter-agy`.
 *
 * `createAdapter(options)` is the BYOH entry point every adapter package
 * implements: it accepts the neutral launch settings a host exposes (executable
 * path, extra argv, env) and returns a ready `AgentAdapter`.
 */
import { type AcpAdapterSpec, defineAcpAdapter } from '@dirijen/acp';
import {
  type AdapterCtx,
  type AdapterLaunchOptions,
  type AgentAdapter,
  withLaunchEnv,
} from '@dirijen/protocol/adapter';
import { agySpec, listAgyCommands } from './agy.ts';
import { readAgyHistory } from './agy-history.ts';
import { createAgyIntegrationMethods, listAgyMcpServers } from './agy-mcp.ts';
import { type AgyQuotaOptions, readAgyQuota } from './agy-quota.ts';
import { listAgyConversations } from './agy-sessions.ts';

export { agySpec, parseAgyLoginStatus, questionFromUpdate } from './agy.ts';

export interface AgyAdapterOptions extends AdapterLaunchOptions {
  /** Pass `--process-per-session` to `agy acp` (default `true`). */
  processPerSession?: boolean;
  /** Optional `--app-data-dir` profile path. */
  appDataDir?: string;
}

/**
 * Add the no-turn quota read (`agy usage`) the ACP spec cannot express: ACP
 * maps session traffic, quota is an account question asked of the CLI itself.
 */
function withQuota(adapter: AgentAdapter, opts: AgyQuotaOptions): AgentAdapter {
  return {
    ...adapter,
    quota: (env) => readAgyQuota({ ...opts, ...(env === undefined ? {} : { env }) }),
  };
}

/** The `agy` adapter. Pass a context to share the runtime's logging or fakes. */
export const createAgyAdapter = (deps: { ctx?: AdapterCtx } = {}): AgentAdapter =>
  withQuota(defineAcpAdapter(agySpec, deps), deps.ctx ? { ctx: deps.ctx } : {});

/** The spec with the caller's launch settings folded in. */
function agySpecFor(options: AgyAdapterOptions): AcpAdapterSpec {
  const binary = options.binary ?? 'agy';
  const extra = options.extraArgs ?? [];
  const processPerSession = options.processPerSession !== false;
  const appDataDir = options.appDataDir?.trim() || undefined;
  const baseArgs = ['acp'];
  if (processPerSession && !extra.includes('--process-per-session')) {
    baseArgs.push('--process-per-session');
  }
  if (appDataDir && !extra.includes('--app-data-dir')) {
    baseArgs.push('--app-data-dir', appDataDir);
  }
  const loginArgs = appDataDir ? [binary, 'login', '--app-data-dir', appDataDir] : [binary, 'login'];
  const probeArgs = appDataDir ? ['login', '--status', '--app-data-dir', appDataDir] : ['login', '--status'];

  const probeAuth =
    agySpec.probe.auth?.kind === 'anyOf'
      ? {
          kind: 'anyOf' as const,
          checks: agySpec.probe.auth.checks.map((c) =>
            c.kind === 'command' ? { ...c, args: probeArgs } : c,
          ),
        }
      : agySpec.probe.auth;

  return {
    ...agySpec,
    argv: [binary, ...baseArgs, ...extra],
    probe: {
      ...agySpec.probe,
      binary,
      ...(probeAuth === undefined ? {} : { auth: probeAuth }),
    },
    login: { argv: loginArgs },
    nativeSessions: (opts) =>
      listAgyConversations({
        ...opts,
        binary,
        ...(appDataDir === undefined ? {} : { appDataDir }),
      }),
    nativeHistory: (opts) => readAgyHistory({ ...opts, ...(appDataDir === undefined ? {} : { appDataDir }) }),
    mcpServers: (mcpOpts) =>
      listAgyMcpServers({
        ...(mcpOpts.env === undefined ? {} : { env: mcpOpts.env }),
        binary,
        ...(appDataDir === undefined ? {} : { appDataDir }),
      }),
    ...createAgyIntegrationMethods(appDataDir),
    listCommands: (cmdOpts) =>
      listAgyCommands({
        ...(cmdOpts.cwd === undefined ? {} : { cwd: cmdOpts.cwd }),
        ...(cmdOpts.env === undefined ? {} : { env: cmdOpts.env }),
        ...(appDataDir === undefined ? {} : { appDataDir }),
      }),
  };
}

/** BYOH factory: one adapter, configured by the host's launch settings. */
export function createAdapter(options: AgyAdapterOptions = {}): AgentAdapter {
  const adapter = withQuota(defineAcpAdapter(agySpecFor(options), options.ctx ? { ctx: options.ctx } : {}), {
    binary: options.binary ?? 'agy',
    ...(options.appDataDir?.trim() ? { appDataDir: options.appDataDir.trim() } : {}),
    ...(options.ctx ? { ctx: options.ctx } : {}),
  });
  return withLaunchEnv(adapter, options.env);
}

export default createAdapter();
