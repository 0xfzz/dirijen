/**
 * Pure lifetime accounting for one adapter turn: tracks open tool calls,
 * background tasks, and subagents, and produces the cancellation events and
 * warning notice when a turn ends abnormally. The Effect driver in
 * `turn-consume.ts` owns iteration, error capture, and publishing.
 */
import { type AgentEvent, assertNever } from '@dirijen/protocol';
import { closeOpenLifetimes } from './lifetimes.ts';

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

  return {
    observe(event) {
      switch (event.type) {
        case 'tool.call':
        case 'tool.progress':
          openTools.add(event.id);
          break;
        case 'tool.result':
          openTools.delete(event.id);
          break;
        case 'task.started':
          openTasks.add(event.taskId);
          break;
        case 'task.finished':
          openTasks.delete(event.taskId);
          break;
        case 'subagent.started':
          openSubagents.add(event.agentId);
          break;
        case 'subagent.finished':
          openSubagents.delete(event.agentId);
          break;
        // Other events do not affect open-lifetime accounting.
        case 'session.started':
        case 'turn.started':
        case 'text.delta':
        case 'thinking.delta':
        case 'diff':
        case 'plan':
        case 'commands':
        case 'session.info':
        case 'config':
        case 'mcp.servers':
        case 'suggestions':
        case 'task.updated':
        case 'compaction':
        case 'permission.request':
        case 'usage':
        case 'state':
        case 'turn.completed':
        case 'error':
        case 'notice':
        case 'retry':
        case 'quota':
        case 'raw':
          break;
        default:
          assertNever(event, 'unhandled lifetime event');
      }
    },
    finish({ signalAborted, stopReason }) {
      if (finalReason !== undefined) return { reason: finalReason, events: [] };
      finalReason = signalAborted ? 'cancelled' : stopReason;
      const events =
        finalReason === 'cancelled' || finalReason === 'error' || finalReason === 'unknown'
          ? closeOpenLifetimes({ tools: openTools, tasks: openTasks, subagents: openSubagents }, 'turn_ended')
          : [];
      return { reason: finalReason, events };
    },
    hasOpenLifetimes() {
      return openTools.size > 0 || openTasks.size > 0 || openSubagents.size > 0;
    },
  };
}
