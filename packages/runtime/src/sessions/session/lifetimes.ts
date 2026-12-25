/**
 * Shared cancellation event builder for open tool calls, background tasks,
 * and subagents left running when a turn ends abnormally or a runtime recovers.
 */
import type { AgentEvent } from '@dirijen/protocol';

export interface OpenLifetimes {
  readonly tools: Set<string>;
  readonly tasks: Set<string>;
  readonly subagents: Set<string>;
}

export type CloseLifetimesReason = 'startup' | 'turn_ended';

const LIFETIME_LABELS = [
  ['tools', 'tool call'],
  ['tasks', 'background task'],
  ['subagents', 'subagent'],
] as const;

/**
 * Build cancellation events and one warning notice for every open lifetime,
 * then clear the sets so a second call is a no-op.
 */
export function closeOpenLifetimes(open: OpenLifetimes, reason: CloseLifetimesReason): AgentEvent[] {
  const { tools, tasks, subagents } = open;
  if (tools.size === 0 && tasks.size === 0 && subagents.size === 0) return [];

  const events: AgentEvent[] = [
    ...[...tools].map((id): AgentEvent => ({ type: 'tool.result', id, status: 'declined' })),
    ...[...tasks].map((taskId): AgentEvent => ({ type: 'task.finished', taskId, status: 'cancelled' })),
    ...[...subagents].map(
      (agentId): AgentEvent => ({ type: 'subagent.finished', agentId, status: 'cancelled' }),
    ),
  ];
  const parts = LIFETIME_LABELS.flatMap(([key, label]) => {
    const n = open[key].size;
    if (n === 0) return [];
    const noun = `${n} ${label}${n === 1 ? '' : 's'}`;
    return [
      reason === 'startup' ? `${noun} still running` : `${noun} ${n === 1 ? 'was' : 'were'} still running`,
    ];
  });
  const message =
    reason === 'startup'
      ? `marked ${parts.join(', ')} cancelled on startup — still running when the previous runtime stopped`
      : `the turn ended while ${parts.join(', ')} — marked cancelled in the transcript`;
  events.push({ type: 'notice', level: 'warning', message });

  tools.clear();
  tasks.clear();
  subagents.clear();
  return events;
}
