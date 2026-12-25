/**
 * `@dirijen/protocol/adapter` — the surface a WRAPPER imports.
 *
 * A wrapper translates one harness into the Dirijen Protocol. It lives in its own
 * package and imports this module for the protocol contract, `defineAdapter`,
 * typed errors, and the `AdapterCtx` I/O interface. The concrete OS binding
 * (`createCtx`) lives in `@dirijen/platform`; protocol-specific wrapper toolkits
 * live outside the protocol (`@dirijen/exec`, `@dirijen/acp`, …).
 */

export * from './contract/adapter.ts';
export * from './contract/attention.ts';
export * from './contract/commands.ts';
export * from './contract/events.ts';
export * from './contract/integrations.ts';
export * from './contract/mcp.ts';
export * from './contract/message.ts';
export * from './contract/primitives.ts';
export * from './contract/state.ts';
export * from './contract/tool.ts';
export * from './contract/version.ts';

import type { AgentAdapter, Capabilities } from './contract/adapter.ts';
import type { AttentionCapabilities } from './contract/attention.ts';
import type { AdapterCtx } from './contract/ctx.ts';
import { CONTRACT_VERSION } from './contract/version.ts';
import { AdapterInvalidError } from './errors.ts';

/** Defaults an adapter may omit. Everything required is required. */
export interface AdapterDefinition
  extends Omit<AgentAdapter, 'contract' | 'capabilities' | 'attention' | 'tier'> {
  /** Defaults to `T2`: a hand-written adapter is by definition not a manifest. */
  tier?: AgentAdapter['tier'];
  /** Defaults to a streaming, non-MCP adapter. */
  capabilities?: Partial<Capabilities>;
  /** Defaults to "cannot ask", which is the safe direction to fail. */
  attention?: Partial<AttentionCapabilities>;
}

const CAPABILITY_DEFAULTS: Capabilities = {
  streaming: true,
  resume: false,
  mcp: false,
  images: false,
  // Absent-by-default gating flags: an adapter author opts IN by declaring the
  // behavior that makes them true, so nothing is advertised that does not work.
  commands: false,
  fork: false,
  modes: false,
  cancel: false,
  structuredOutput: false,
  effort: false,
  login: false,
};

const ATTENTION_DEFAULTS: AttentionCapabilities = {
  structured: false,
  kinds: [],
  outcomes: [],
  persistence: 'none',
  policyBinding: false,
  policyIntercept: false,
};

/**
 * Declare an adapter.
 *
 * A thin, typed constructor: it stamps the contract version and fills the
 * capability/attention defaults so an adapter author writes only what makes their
 * harness different. Errors here are authoring mistakes, and are worth failing
 * loudly at import time rather than at the first turn.
 */
export function defineAdapter(definition: AdapterDefinition): AgentAdapter {
  if (!definition.id || !/^[a-z0-9][a-z0-9-]*$/.test(definition.id)) {
    throw new AdapterInvalidError(
      'defineAdapter.id',
      `must be a lowercase slug (got ${JSON.stringify(definition.id)}) — ` +
        'it is the binary name, lowercased (e.g. "mytool", not "MyTool CLI")',
    );
  }
  if (typeof definition.run !== 'function') {
    throw new AdapterInvalidError(`defineAdapter(${definition.id}).run`, "'run' is required");
  }
  if (typeof definition.probe !== 'function') {
    throw new AdapterInvalidError(`defineAdapter(${definition.id}).probe`, "'probe' is required");
  }

  const attention = { ...ATTENTION_DEFAULTS, ...definition.attention };
  if (!attention.structured && definition.onNoAnswer === undefined) {
    attention.outcomes = [];
  }

  return {
    ...definition,
    contract: CONTRACT_VERSION,
    tier: definition.tier ?? 'T2',
    capabilities: { ...CAPABILITY_DEFAULTS, ...definition.capabilities },
    attention,
    auth: definition.auth,
  };
}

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
export { AdapterInvalidError, DirijenError, type DirijenErrorCode, ModelError } from './errors.ts';
export { type CanonicalPermissionModeId, PERMISSION_MODE_IDS } from './permissions.ts';
export { escapeRegex, fnv1a32, fnv1a32Hex, isRecord, parseJson } from './pure.ts';

/**
 * The options a host passes to an adapter package's `createAdapter()`.
 *
 * Deliberately tiny and harness-neutral: where the executable lives, extra argv,
 * and environment overrides. Anything a specific harness needs beyond this is
 * declared in that package's own `settingsSchema` and accepted by its factory as
 * extra keys — core never learns a harness's vocabulary.
 */
export interface AdapterLaunchOptions {
  /** A path or bare command name, when the binary is not on `PATH` under its own name. */
  binary?: string;
  /** Extra argv appended after the wrapper's own launch command. */
  extraArgs?: string[];
  /**
   * Fixed environment variables added to every harness process this adapter spawns.
   *
   * Settings forms collect a list of `KEY=VALUE` entries (`array` of strings), while
   * code passes a map. Both are accepted; {@link normalizeLaunchEnv} is the one place
   * that turns the first into the second.
   */
  env?: Record<string, string> | readonly string[];
  /** Share a `AdapterCtx` (logging, process spawning, tests). */
  ctx?: AdapterCtx;
}

/**
 * Accept either a settings-form list (`['A=1', 'B=2']`) or a map, and produce the
 * map every transport expects. Malformed entries are skipped, not thrown: an env
 * typo must not make a harness uninstallable.
 */
export function normalizeLaunchEnv(
  env: Record<string, string> | readonly string[] | undefined,
): Record<string, string> {
  if (env === undefined) return {};
  // `Array.isArray` does not narrow `readonly string[]`, so the list branch is explicit.
  if (Array.isArray(env)) {
    const parsed: Record<string, string> = {};
    for (const entry of env as readonly string[]) {
      if (typeof entry !== 'string') continue;
      const index = entry.indexOf('=');
      if (index <= 0) continue;
      const key = entry.slice(0, index).trim();
      if (key === '') continue;
      parsed[key] = entry.slice(index + 1);
    }
    return parsed;
  }
  return { ...(env as Record<string, string>) };
}

/**
 * Fold fixed launch env into an adapter, once, so every wrapper supports
 * `createAdapter({ env })` without re-implementing the merge.
 *
 * A per-call `env` is the caller's (the host's runtime default); the adapter's own
 * launch settings win when keys collide, which is the documented precedence:
 * "set it in the harness settings to override the host".
 */
export function withLaunchEnv(
  adapter: AgentAdapter,
  env: Record<string, string> | readonly string[] | undefined,
): AgentAdapter {
  const fixed = normalizeLaunchEnv(env);
  if (Object.keys(fixed).length === 0) return adapter;
  const mergeEnv = (callerEnv: Record<string, string> | undefined): Record<string, string> => ({
    ...callerEnv,
    ...fixed,
  });

  const openSession = adapter.openSession;
  const models = adapter.models;
  const quota = adapter.quota;
  const login = adapter.login;
  const listNativeSessions = adapter.listNativeSessions;
  const readNativeHistory = adapter.readNativeHistory;
  const listMcpServers = adapter.listMcpServers;
  const listCommands = adapter.listCommands;
  const inspectIntegrations = adapter.inspectIntegrations;
  const installIntegration = adapter.installIntegration;

  // Invoke every wrapped method through the original adapter receiver so a
  // class-based adapter keeps its `this` for every method, not just probe/run.
  return {
    ...adapter,
    probe: (callerEnv) => adapter.probe(mergeEnv(callerEnv)),
    run: (opts) => adapter.run({ ...opts, env: mergeEnv(opts.env) }),
    ...(openSession
      ? {
          openSession: (launch) => openSession.call(adapter, { ...launch, env: mergeEnv(launch.env) }),
        }
      : {}),
    ...(models ? { models: (callerEnv) => models.call(adapter, mergeEnv(callerEnv)) } : {}),
    ...(quota ? { quota: (callerEnv) => quota.call(adapter, mergeEnv(callerEnv)) } : {}),
    ...(login ? { login: (opts) => login.call(adapter, { ...opts, env: mergeEnv(opts?.env) }) } : {}),
    ...(listNativeSessions
      ? {
          listNativeSessions: (opts) =>
            listNativeSessions.call(adapter, { ...opts, env: mergeEnv(opts.env) }),
        }
      : {}),
    ...(readNativeHistory
      ? {
          readNativeHistory: (opts) => readNativeHistory.call(adapter, { ...opts, env: mergeEnv(opts.env) }),
        }
      : {}),
    ...(listMcpServers
      ? {
          listMcpServers: (opts) => listMcpServers.call(adapter, { ...opts, env: mergeEnv(opts.env) }),
        }
      : {}),
    ...(listCommands
      ? {
          listCommands: (opts) => listCommands.call(adapter, { ...opts, env: mergeEnv(opts.env) }),
        }
      : {}),
    ...(inspectIntegrations
      ? {
          inspectIntegrations: (opts) =>
            inspectIntegrations.call(adapter, { ...opts, env: mergeEnv(opts.env) }),
        }
      : {}),
    ...(installIntegration
      ? {
          installIntegration: (opts) =>
            installIntegration.call(adapter, { ...opts, env: mergeEnv(opts.env) }),
        }
      : {}),
  };
}
