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
import { createCtx } from '@dirijen/platform';
import {
  type AdapterCtx,
  type AdapterLaunchOptions,
  type AgentAdapter,
  withLaunchEnv,
} from '@dirijen/protocol/adapter';
import { agySpec, listAgyCommands } from './agy.ts';
import { readAgyHistory } from './agy-history.ts';
import { createAgyIntegrationMethods, listAgyMcpServers } from './agy-mcp.ts';
import { withAgyNormalization } from './agy-normalize.ts';
import { type AgyQuotaOptions, readAgyQuota } from './agy-quota.ts';
import { listAgyConversations } from './agy-sessions.ts';
import { agyDescriptor } from './descriptor.ts';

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

function bindAgySpec(
  spec: AcpAdapterSpec,
  ctx: AdapterCtx,
  opts: { binary?: string; appDataDir?: string } = {},
): AcpAdapterSpec {
  const binary = opts.binary ?? spec.argv[0] ?? agyDescriptor.binary;
  const appDataDir = opts.appDataDir;
  const appData = appDataDir === undefined ? {} : { appDataDir };
  return {
    ...spec,
    nativeSessions: (listOpts) => listAgyConversations({ ...listOpts, binary, ...appData, ctx }),
    nativeHistory: (historyOpts) => readAgyHistory({ ...historyOpts, ...appData, ctx }),
    mcpServers: (mcpOpts) => listAgyMcpServers({ ...mcpOpts, binary, ...appData, ctx }),
    ...createAgyIntegrationMethods(appDataDir, ctx),
    listCommands: (cmdOpts) => listAgyCommands({ ...cmdOpts, ...appData, ctx }),
  };
}

/** The `agy` adapter. Pass a context to share the runtime's logging or fakes. */
export const createAgyAdapter = (deps: { ctx?: AdapterCtx } = {}): AgentAdapter => {
  const ctx = deps.ctx ?? createCtx({ quiet: true });
  return withQuota(withAgyNormalization(defineAcpAdapter(bindAgySpec(agySpec, ctx), { ctx })), {
    ctx,
  });
};

/** The spec with the caller's launch settings folded in. */
function agySpecFor(options: AgyAdapterOptions): AcpAdapterSpec {
  const binary = options.binary ?? agyDescriptor.binary;
  const extra = options.extraArgs ?? [];
  const processPerSession = options.processPerSession !== false;
  const appDataDir = options.appDataDir?.trim() || undefined;
  const baseArgs: string[] = [...agyDescriptor.acpArgs].filter(
    (arg) => arg !== agyDescriptor.processPerSessionFlag || processPerSession,
  );
  if (
    processPerSession &&
    !extra.includes(agyDescriptor.processPerSessionFlag) &&
    !baseArgs.includes(agyDescriptor.processPerSessionFlag)
  ) {
    baseArgs.push(agyDescriptor.processPerSessionFlag);
  }
  if (appDataDir && !extra.includes(agyDescriptor.appDataDirFlag)) {
    baseArgs.push(agyDescriptor.appDataDirFlag, appDataDir);
  }
  const loginArgs = appDataDir
    ? [binary, ...agyDescriptor.loginArgs, agyDescriptor.appDataDirFlag, appDataDir]
    : [binary, ...agyDescriptor.loginArgs];
  const probeArgs = appDataDir
    ? [...agyDescriptor.loginStatusArgs, agyDescriptor.appDataDirFlag, appDataDir]
    : [...agyDescriptor.loginStatusArgs];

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
  const ctx = options.ctx ?? createCtx({ quiet: true });
  const binary = options.binary ?? agyDescriptor.binary;
  const appDataDir = options.appDataDir?.trim() || undefined;
  const adapter = withQuota(
    withAgyNormalization(
      defineAcpAdapter(
        bindAgySpec(agySpecFor(options), ctx, {
          binary,
          ...(appDataDir === undefined ? {} : { appDataDir }),
        }),
        { ctx },
      ),
    ),
    {
      binary,
      ...(appDataDir === undefined ? {} : { appDataDir }),
      ctx,
    },
  );
  return withLaunchEnv(adapter, options.env);
}

export default createAdapter();
