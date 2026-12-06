/**
 * Folding agent events into session state.
 *
 * Strategy: one small handler per event type, looked up in a table. Adding an
 * event means adding one entry, not editing a switch inside a 900-line closure.
 * A type with no handler is not an error — most events do not touch the session.
 */

import type { Session } from '../../contract/api.ts';
import type { AgentEvent, Usage } from '../../contract/events.ts';
import { mergeMcpStatus } from '../../contract/mcp.ts';
import type { Bus } from '../bus.ts';
import type { Lifecycle } from './lifecycle.ts';
import { seedSessionMcpStatus } from './mcp.ts';
import type { ModelCatalog } from './models.ts';

export interface ReducerDeps {
  bus: Bus;
  lifecycle: Lifecycle;
  models: ModelCatalog;
}

export type EventReducer = (session: Session, event: AgentEvent) => void;

/** A `usage` event is a partial report; merge what it says over the last reading. */
function recordUsage(session: Session, usage: Usage | undefined): void {
  if (usage === undefined) return;
  session.usage = { ...session.usage, ...usage };
}

const usageFields = (event: { type: string } & Usage): Usage => {
  const { type: _type, ...fields } = event;
  return fields;
};

type Handler<T extends AgentEvent['type']> = (
  session: Session,
  event: Extract<AgentEvent, { type: T }>,
) => void;
type Handlers = { [T in AgentEvent['type']]?: Handler<T> };

export function createEventReducer(deps: ReducerDeps): EventReducer {
  const { bus, lifecycle, models } = deps;

  const handlers: Handlers = {
    'session.started'(session, event) {
      session.nativeId = event.sessionId;
      // The branch is taken: from here this session continues under its own id,
      // and re-sending `fork` would branch the same conversation twice.
      session.forkFrom = null;
      if (event.model) session.activeModel = event.model;
      if (event.availableModels && event.availableModels.length > 0) {
        models.learn(session.adapterId, event.availableModels);
      }
      // The harness's own mode list, learned once per turn. It is the only
      // honest source for translating our canonical ids.
      if (event.modes) {
        session.availableModes = event.modes.available;
        session.modeCurrent = event.modes.current;
        lifecycle.touch(session);
      }
    },

    'permission.request'(session, event) {
      if (!session.pendingAttention.includes(event.request.id)) {
        session.pendingAttention.push(event.request.id);
      }
      if (session.state === 'working') lifecycle.setState(session, 'blocked');
    },

    error(session, event) {
      session.error = event.message;
    },

    commands(session, event) {
      // A REPLACEMENT list, so it is assigned wholesale — never merged.
      session.commands = event.commands;
      bus.publishRuntime(
        { type: 'session.commands', sessionId: session.id, commands: event.commands },
        session.id,
      );
      lifecycle.touch(session);
    },

    config(session, event) {
      // A REPLACEMENT list, like `commands`: the harness owns the set and its values.
      session.configOptions = event.options;
      lifecycle.touch(session);
    },

    'mcp.servers'(session, event) {
      const merged = mergeMcpStatus(
        seedSessionMcpStatus(session.mcpServers),
        session.mcpStatus,
        event.servers,
      );
      session.mcpStatus = merged;
      bus.publishRuntime({ type: 'session.mcpServers', sessionId: session.id, servers: merged }, session.id);
      lifecycle.touch(session);
    },

    suggestions(session, event) {
      session.suggestions = event.items;
      lifecycle.touch(session);
    },

    'session.info'(session, event) {
      if (!event.title || session.title) return;
      session.title = event.title;
      lifecycle.touch(session);
    },

    // Live telemetry. These handlers never replace the session object, so a
    // frequent `usage` stream (ACP sends one per chunk) costs no persistence
    // write; `turn.completed` persists the final reading.
    usage(session, event) {
      recordUsage(session, usageFields(event));
    },

    'turn.completed'(session, event) {
      recordUsage(session, event.usage);
      lifecycle.touch(session);
    },

    compaction(session, event) {
      // A finished compaction is a fresh window reading: move the meter now
      // rather than waiting for the next turn's usage report.
      recordUsage(
        session,
        event.status === 'completed' && event.tokensAfter !== undefined
          ? { contextTokens: event.tokensAfter }
          : undefined,
      );
      lifecycle.touch(session);
    },
  };

  return (session, event) => {
    // The cast is the table's one unavoidable seam: TypeScript cannot correlate a
    // runtime key with the matching handler's parameter type.
    const handle = handlers[event.type] as ((s: Session, e: AgentEvent) => void) | undefined;
    handle?.(session, event);
  };
}
