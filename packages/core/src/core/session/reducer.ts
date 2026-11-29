/**
 * Folding agent events into session state.
 *
 * Strategy: one small handler per event type, looked up in a table. Adding an
 * event means adding one entry, not editing a switch inside a 900-line closure.
 * A type with no handler is not an error — most events do not touch the session.
 */

import type { Session } from '../../contract/api.ts';
import type { AgentEvent } from '../../contract/events.ts';
import type { Bus } from '../bus.ts';
import type { Registry } from '../registry.ts';
import type { Lifecycle } from './lifecycle.ts';
import type { ModelCatalog } from './models.ts';

export interface ReducerDeps {
  bus: Bus;
  registry: Registry;
  lifecycle: Lifecycle;
  models: ModelCatalog;
}

export type EventReducer = (session: Session, event: AgentEvent) => void;

type Handler<T extends AgentEvent['type']> = (
  session: Session,
  event: Extract<AgentEvent, { type: T }>,
) => void;
type Handlers = { [T in AgentEvent['type']]?: Handler<T> };

/** The argv a session can be resumed with must be a bare command, ≤64 elems, ≤8 KiB (C6). */
const MAX_RESUME_ARGV = 64;
const MAX_RESUME_ARGV_BYTES = 8192;

export function boundedArgv(argv: string[]): string[] | null {
  const fits =
    argv.length > 0 && argv.length <= MAX_RESUME_ARGV && argv.join(' ').length <= MAX_RESUME_ARGV_BYTES;
  return fits ? argv : null;
}

export function createEventReducer(deps: ReducerDeps): EventReducer {
  const { bus, registry, lifecycle, models } = deps;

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
      session.resumeArgv = boundedArgv(registry.get(session.adapterId).resumeArgv(event.sessionId));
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

    suggestions(session, event) {
      session.suggestions = event.items;
      lifecycle.touch(session);
    },

    'session.info'(session, event) {
      // A title the CALLER gave is never overwritten: they named this session,
      // and the harness renaming it later would silently undo that. Only a
      // title we never had is filled in.
      if (!event.title || session.titleSource === 'user') return;
      session.title = event.title;
      session.titleSource = 'harness';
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
