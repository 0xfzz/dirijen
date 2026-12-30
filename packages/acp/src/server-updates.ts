/**
 * P3-2 strategic hook: map normalized Dirijen `AgentEvent` frames onto ACP
 * `session/update` notification payloads so Dirijen can act as an ACP server
 * for external editors without coupling `@dirijen/runtime` to ACP.
 */
import type { AgentEvent } from '@dirijen/protocol';

export interface AcpSessionUpdateNotification {
  readonly jsonrpc: '2.0';
  readonly method: 'session/update';
  readonly params: {
    readonly sessionId: string;
    readonly update: Readonly<Record<string, unknown>>;
  };
}

type EventMapper = (event: AgentEvent) => Readonly<Record<string, unknown>> | null;

const EVENT_MAPPERS: Partial<Record<AgentEvent['type'], EventMapper>> = {
  'text.delta': (event) =>
    event.type === 'text.delta'
      ? { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: event.text } }
      : null,
  'thinking.delta': (event) =>
    event.type === 'thinking.delta'
      ? { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: event.text } }
      : null,
  'tool.call': (event) =>
    event.type === 'tool.call'
      ? {
          sessionUpdate: 'tool_call',
          toolCallId: event.id,
          title: event.title ?? event.name,
          kind: event.kind ?? 'other',
          status: 'in_progress',
        }
      : null,
  'tool.progress': (event) =>
    event.type === 'tool.progress'
      ? {
          sessionUpdate: 'tool_call_update',
          toolCallId: event.id,
          status: 'in_progress',
          content: [{ type: 'content', content: { type: 'text', text: event.output } }],
        }
      : null,
  'tool.result': (event) =>
    event.type === 'tool.result'
      ? {
          sessionUpdate: 'tool_call_update',
          toolCallId: event.id,
          status: event.status,
        }
      : null,
  plan: (event) => (event.type === 'plan' ? { sessionUpdate: 'plan', entries: event.steps } : null),
  commands: (event) =>
    event.type === 'commands'
      ? { sessionUpdate: 'available_commands_update', availableCommands: event.commands }
      : null,
  'turn.completed': (event) =>
    event.type === 'turn.completed'
      ? {
          sessionUpdate: 'turn_completed',
          stopReason: event.stopReason,
          ...(event.usage !== undefined ? { usage: event.usage } : {}),
        }
      : null,
};

/**
 * Convert a single normalized `AgentEvent` into an ACP `session/update`
 * notification, or return `null` for events with no ACP server-side analog.
 */
export function agentEventToAcpUpdate(
  sessionId: string,
  event: AgentEvent,
): AcpSessionUpdateNotification | null {
  const mapper = EVENT_MAPPERS[event.type];
  if (mapper === undefined) return null;
  const update = mapper(event);
  if (update === null) return null;
  return {
    jsonrpc: '2.0',
    method: 'session/update',
    params: { sessionId, update },
  };
}
