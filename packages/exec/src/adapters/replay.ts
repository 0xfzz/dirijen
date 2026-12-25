/**
 * Fixture replay: the **pure** line mapper for an exec spec.
 *
 * It takes the same `compileRulesForSpec` path `defineExecAdapter` and long-lived
 * sessions use at runtime, but needs no context, no process and no credentials. A
 * wrapper replays the lines it recorded from its own harness through it, so its
 * fixture tests drive the real mapping rather than a parallel copy of it. If the
 * two ever diverged, the fixtures would prove nothing.
 */
import type { AgentEvent, AttentionBinding } from '@dirijen/protocol/adapter';
import type { ExecAdapterSpec } from '../spec.ts';
import { compileRulesForSpec } from './common.ts';

/** Replay has nobody to answer, so nothing is ever asked. */
export const REPLAY_ATTENTION: AttentionBinding = {
  canAsk: false,
  interactive: false,
  onNoAnswer: 'deny',
};

export function replayMapLine(
  spec: ExecAdapterSpec,
  opts: {
    cwd?: string;
    resume?: string;
    /** Collects the frames the mapper writes back (a control answer). */
    onReply?: (data: string) => void;
  } = {},
): (line: string) => Promise<AgentEvent[]> {
  const mapper = compileRulesForSpec(spec, {
    attention: REPLAY_ATTENTION,
    ...(opts.cwd !== undefined ? { cwd: opts.cwd } : {}),
    ...(opts.resume !== undefined ? { resume: opts.resume } : {}),
  });
  return (line) => mapper(line, opts.onReply);
}
