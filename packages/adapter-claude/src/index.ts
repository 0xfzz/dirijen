/**
 * `@dirijen/adapter-claude` — wraps Claude Code for the Dirijen Protocol.
 *
 * The one-shot NDJSON adapter and the long-lived stdio control channel share one
 * spec, so `createAdapter()` gives a host both: `run()` per turn and
 * `openSession()` across turns.
 */

import { defineExecAdapter, type ExecAdapterSpec } from '@dirijen/exec';
import {
  type AdapterCtx,
  type AdapterLaunchOptions,
  type AgentAdapter,
  normalizeLaunchEnv,
  withLaunchEnv,
} from '@dirijen/protocol/adapter';
import { claudeSpec } from './claude.ts';
import { fetchClaudeQuota } from './claude-quota.ts';

export { claudeSpec, parseClaudeAuthStatus } from './claude.ts';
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
}

/** The spec with the caller's launch settings folded in. */
function claudeSpecFor(options: ClaudeAdapterOptions): ExecAdapterSpec {
  const binary = options.binary ?? claudeSpec.launch.argv[0] ?? 'claude';
  const extra = options.extraArgs ?? [];
  if (binary === claudeSpec.launch.argv[0] && extra.length === 0) return claudeSpec;
  return {
    ...claudeSpec,
    probe: { ...claudeSpec.probe, binary },
    login: { argv: [binary, 'auth', 'login'] },
    launch: { ...claudeSpec.launch, argv: [binary, ...claudeSpec.launch.argv.slice(1), ...extra] },
  };
}

/**
 * Add the no-turn quota read the exec spec cannot express: the exec builder
 * maps LINES, this asks the account endpoint directly (see claude-quota.ts).
 */
function withQuota(adapter: AgentAdapter, ctx?: AdapterCtx): AgentAdapter {
  return { ...adapter, quota: (env) => fetchClaudeQuota(env, ctx) };
}

/** Build the Claude Code `AgentAdapter`. */
export const createClaudeAdapter = (deps?: { ctx: AdapterCtx }): AgentAdapter =>
  withQuota(defineExecAdapter(claudeSpec, deps), deps?.ctx);

/** BYOH factory: one adapter, configured by the host's launch settings. */
export function createAdapter(options: ClaudeAdapterOptions = {}): AgentAdapter {
  const adapter = withQuota(
    defineExecAdapter(claudeSpecFor(options), options.ctx ? { ctx: options.ctx } : undefined),
    options.ctx,
  );
  const baseEnv = normalizeLaunchEnv(options.env) ?? {};
  const configDir = options.configDir?.trim();
  const env = configDir ? { ...baseEnv, CLAUDE_CONFIG_DIR: configDir } : baseEnv;
  return withLaunchEnv(adapter, Object.keys(env).length > 0 ? env : undefined);
}

export default createAdapter();
