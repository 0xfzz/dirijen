/**
 * `@dirijen/adapter-claude` — wraps Claude Code for the Dirijen Protocol.
 *
 * The one-shot NDJSON adapter and the long-lived stdio control channel share one
 * spec, so `createAdapter()` gives a host both: `run()` per turn and
 * `openSession()` across turns.
 */

import { defineExecAdapter, type ExecAdapterSpec } from '@dirijen/exec';
import { withModelWindows } from '@dirijen/harness-kit';
import { createCtx } from '@dirijen/platform';
import {
  type AdapterCtx,
  type AdapterLaunchOptions,
  type AgentAdapter,
  normalizeLaunchEnv,
  withLaunchEnv,
} from '@dirijen/protocol/adapter';
import { claudeSpec, listClaudeCommands } from './claude.ts';
import { readClaudeHistory } from './claude-history.ts';
import { createClaudeIntegrationMethods, listClaudeMcpServers } from './claude-mcp.ts';
import { readClaudeModelWindows } from './claude-model-windows.ts';
import { withClaudeNormalization } from './claude-normalize.ts';
import { type ClaudeQuotaOptions, fetchClaudeQuota } from './claude-quota.ts';
import { listClaudeSessions } from './claude-sessions.ts';
import { claudeDescriptor } from './descriptor.ts';

export { claudeSpec, listClaudeCommands, parseClaudeAuthStatus } from './claude.ts';
export { claudeControl, claudePromptFrame, claudeReply } from './claude-control.ts';
export {
  type ClaudeArtifact,
  type ParsedClaudeTranscript,
  parseClaudeTranscript,
  sanitizeClaudeText,
} from './claude-transcript.ts';

export interface ClaudeAdapterOptions extends AdapterLaunchOptions {
  /** Optional `CLAUDE_CONFIG_DIR` path to isolate Claude Code credentials and sessions. */
  configDir?: string;
  /** Inject the HTTP fetch used by the no-turn quota read. */
  fetchImpl?: ClaudeQuotaOptions['fetchImpl'];
  /** Override the quota endpoint URL. */
  quotaEndpoint?: string;
  /** Override the quota request timeout (ms; 0 disables). */
  quotaTimeoutMs?: number;
}

export interface ClaudeAdapterDeps {
  ctx?: AdapterCtx;
  fetchImpl?: ClaudeQuotaOptions['fetchImpl'];
  quotaEndpoint?: string;
  quotaTimeoutMs?: number;
}

/** Bind every ctx-dependent spec method to one runtime context. */
function bindClaudeSpec(spec: ExecAdapterSpec, ctx: AdapterCtx): ExecAdapterSpec {
  return {
    ...spec,
    nativeSessions: (opts) => listClaudeSessions({ ...opts, ctx }),
    nativeHistory: (opts) => readClaudeHistory({ ...opts, ctx }),
    mcpServers: (opts) => listClaudeMcpServers({ ...opts, ctx }),
    ...createClaudeIntegrationMethods(ctx),
    listCommands: (opts) => listClaudeCommands({ ...opts, ctx }),
  };
}

/** The spec with the caller's launch settings folded in. */
function claudeSpecFor(options: ClaudeAdapterOptions): ExecAdapterSpec {
  const binary = options.binary ?? claudeDescriptor.binary;
  const extra = options.extraArgs ?? [];
  if (binary === claudeDescriptor.binary && extra.length === 0) return claudeSpec;
  return {
    ...claudeSpec,
    probe: { ...claudeSpec.probe, binary },
    login: { argv: [binary, ...claudeDescriptor.loginArgs] },
    launch: { ...claudeSpec.launch, argv: [binary, ...claudeDescriptor.launchArgs, ...extra] },
  };
}

function quotaOptionsFrom(source: ClaudeAdapterDeps): ClaudeQuotaOptions {
  return {
    ...(source.fetchImpl === undefined ? {} : { fetchImpl: source.fetchImpl }),
    ...(source.quotaEndpoint === undefined ? {} : { endpoint: source.quotaEndpoint }),
    ...(source.quotaTimeoutMs === undefined ? {} : { timeoutMs: source.quotaTimeoutMs }),
  };
}

/**
 * Add the no-turn quota read the exec spec cannot express: the exec builder
 * maps LINES, this asks the account endpoint directly (see claude-quota.ts).
 */
function withQuota(adapter: AgentAdapter, ctx: AdapterCtx, opts: ClaudeQuotaOptions): AgentAdapter {
  return { ...adapter, quota: (env) => fetchClaudeQuota(env, ctx, opts) };
}

/** The spec-built adapter plus what a spec cannot express: model windows and quota. */
function withClaudeExtras(spec: typeof claudeSpec, ctx: AdapterCtx, quota: ClaudeQuotaOptions): AgentAdapter {
  const adapter = withClaudeNormalization(defineExecAdapter(bindClaudeSpec(spec, ctx), { ctx }));
  const sized = withModelWindows(adapter, (env) => readClaudeModelWindows(ctx, env));
  return withQuota(sized, ctx, quota);
}

/** Build the Claude Code `AgentAdapter`. */
export const createClaudeAdapter = (deps: ClaudeAdapterDeps = {}): AgentAdapter => {
  const ctx = deps.ctx ?? createCtx({ quiet: true });
  return withClaudeExtras(claudeSpec, ctx, quotaOptionsFrom(deps));
};

/** BYOH factory: one adapter, configured by the host's launch settings. */
export function createAdapter(options: ClaudeAdapterOptions = {}): AgentAdapter {
  const ctx = options.ctx ?? createCtx({ quiet: true });
  const adapter = withClaudeExtras(claudeSpecFor(options), ctx, quotaOptionsFrom(options));
  const baseEnv = normalizeLaunchEnv(options.env);
  const configDir = options.configDir?.trim();
  const env = configDir ? { ...baseEnv, [claudeDescriptor.configDir.envVar]: configDir } : baseEnv;
  return withLaunchEnv(adapter, Object.keys(env).length > 0 ? env : undefined);
}

export default createAdapter();
