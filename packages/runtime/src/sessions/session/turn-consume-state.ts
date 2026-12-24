/**
 * Pure lifetime accounting for one adapter turn: tracks open tool calls,
 * background tasks, and subagents, and produces the cancellation events and
 * warning notice when a turn ends abnormally. The Effect driver in
 * `turn-consume.ts` owns iteration, error capture, and publishing.
 */
import type { AgentEvent } from '@dirijen/protocol';

export interface TurnConsumeState {
  observe(event: AgentEvent): void;
  finish(input: { signalAborted: boolean; stopReason: string }): {
    reason: string;
    events: AgentEvent[];
  };
  hasOpenLifetimes(): boolean;
}

export function createTurnConsumeState(): TurnConsumeState {
  const openTools = new Set<string>();
  const openTasks = new Set<string>();
  const openSubagents = new Set<string>();
  let finalReason: string | undefined;

  const closeOpenLifetimes = (): AgentEvent[] => {
    if (openTools.size === 0 && openTasks.size === 0 && openSubagents.size === 0) return [];
    const events: AgentEvent[] = [];
    for (const toolId of openTools) {
      events.push({ type: 'tool.result', id: toolId, status: 'declined' });
    }
    for (const taskId of openTasks) {
      events.push({ type: 'task.finished', taskId, status: 'cancelled' });
    }
    for (const agentId of openSubagents) {
      events.push({ type: 'subagent.finished', agentId, status: 'cancelled' });
    }
    const parts: string[] = [];
    if (openTools.size > 0) {
      parts.push(`${openTools.size} tool call${openTools.size === 1 ? ' was' : 's were'} still running`);
    }
    if (openTasks.size > 0) {
      parts.push(
        `${openTasks.size} background task${openTasks.size === 1 ? ' was' : 's were'} still running`,
      );
    }
    if (openSubagents.size > 0) {
      parts.push(
        `${openSubagents.size} subagent${openSubagents.size === 1 ? ' was' : 's were'} still running`,
      );
    }
    events.push({
      type: 'notice',
      level: 'warning',
      message: `the turn ended while ${parts.join(', ')} — marked cancelled in the transcript`,
    });
    openTools.clear();
    openTasks.clear();
    openSubagents.clear();
    return events;
  };

  return {
    observe(event) {
      if (event.type === 'tool.call' || event.type === 'tool.progress') openTools.add(event.id);
      else if (event.type === 'tool.result') openTools.delete(event.id);
      if (event.type === 'task.started') openTasks.add(event.taskId);
      else if (event.type === 'task.finished') openTasks.delete(event.taskId);
      else if (event.type === 'subagent.started') openSubagents.add(event.agentId);
      else if (event.type === 'subagent.finished') openSubagents.delete(event.agentId);
    },
    finish({ signalAborted, stopReason }) {
      if (finalReason !== undefined) return { reason: finalReason, events: [] };
      finalReason = signalAborted ? 'cancelled' : stopReason;
      const events =
        finalReason === 'cancelled' || finalReason === 'error' || finalReason === 'unknown'
          ? closeOpenLifetimes()
          : [];
      return { reason: finalReason, events };
    },
    hasOpenLifetimes() {
      return openTools.size > 0 || openTasks.size > 0 || openSubagents.size > 0;
    },
  };
}
