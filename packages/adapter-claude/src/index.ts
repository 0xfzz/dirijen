/**
 * `@dirijen/adapter-claude` — wraps Claude Code for the Dirijen Protocol.
 *
 * The one-shot NDJSON adapter and the long-lived stdio control channel share one
 * spec, so `createAdapter()` gives a host both: `run()` per turn and
 * `openSession()` across turns.
 */
import {
  type AdapterLaunchOptions,
  type AgentAdapter,
  type CoreCtx,
  withLaunchEnv,
} from '@dirijen/core/adapter';
import { defineExecAdapter, type ExecAdapterSpec } from '@dirijen/exec';
import { claudeSpec } from './claude.ts';

export { claudeControl, claudePromptFrame, claudeReply } from './claude-control.ts';
export { claudeSpec };

/** The spec with the caller's launch settings folded in. */
function claudeSpecFor(options: AdapterLaunchOptions): ExecAdapterSpec {
  const binary = options.binary ?? claudeSpec.launch.argv[0] ?? 'claude';
  const extra = options.extraArgs ?? [];
  if (binary === claudeSpec.launch.argv[0] && extra.length === 0) return claudeSpec;
  return {
    ...claudeSpec,
    probe: { ...claudeSpec.probe, binary },
    launch: { ...claudeSpec.launch, argv: [binary, ...claudeSpec.launch.argv.slice(1), ...extra] },
  };
}

/** Build the Claude Code `AgentAdapter`. */
export const createClaudeAdapter = (deps?: { ctx: CoreCtx }): AgentAdapter =>
  defineExecAdapter(claudeSpec, deps);

/** BYOH factory: one adapter, configured by the host's launch settings. */
export function createAdapter(options: AdapterLaunchOptions = {}): AgentAdapter {
  const adapter = defineExecAdapter(claudeSpecFor(options), options.ctx ? { ctx: options.ctx } : undefined);
  return withLaunchEnv(adapter, options.env);
}

export default createAdapter();
