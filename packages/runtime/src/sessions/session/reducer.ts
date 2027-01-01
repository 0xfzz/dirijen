/**
 * Folding agent events into session state.
 *
 * Strategy: one small handler per event type, looked up in a table. Adding an
 * event means adding one entry, not editing a switch inside a 900-line closure.
 * A type with no handler is not an error — most events do not touch the session.
 */

import type { AgentEvent, Command, QuotaWindow, Session, Usage } from '@dirijen/protocol';
import { assertNever, mergeMcpStatus } from '@dirijen/protocol';
import { addPendingAttention } from '../../attention.ts';
import type { Bus } from '../../bus.ts';
import { projectThoughtConfig } from './effort-projection.ts';
import type { Lifecycle } from './lifecycle.ts';
import { seedSessionMcpStatus } from './mcp.ts';
import type { ModelCatalog } from './models.ts';

export interface ReducerDeps {
  bus: Bus;
  lifecycle: Lifecycle;
  models: ModelCatalog;
  /** Adds the commands the runtime itself answers to a harness's catalogue. */
  completeCommands?: (session: Session, commands: Command[]) => Command[];
}

export type EventReducer = (session: Session, event: AgentEvent) => void;

/**
 * A `usage` event is a PARTIAL report: merge what it says over the last reading.
 *
 * A field the harness did not report is dropped rather than merged as
 * `undefined`, because `{...old, ...new}` would otherwise let one partial report
 * erase a figure an earlier one established — a wrapper that always lists the
 * keys it knows, with `undefined` for the ones it does not, would wipe
 * `contextWindow` on the very next frame and the context meter would lose its
 * denominator mid-turn.
 */
/** The fields a partial report actually carries, `undefined` ones dropped. */
function definedFields<T extends object>(report: T): Partial<T> {
  const reported: Record<string, unknown> = {};
  for (const [field, value] of Object.entries(report)) {
    if (value !== undefined) reported[field] = value;
  }
  return reported as Partial<T>;
}

function recordUsage(session: Session, usage: Usage | undefined): void {
  if (usage === undefined) return;
  const reported = definedFields(usage);
  if (Object.keys(reported).length === 0) return;
  session.usage = { ...session.usage, ...reported };
}

const usageFields = (event: { type: string } & Usage): Usage => {
  const { type: _type, ...fields } = event;
  return fields;
};

/**
 * Which rolling window a reading belongs to.
 *
 * Both halves matter: two different model groups can each carry a weekly
 * window, and one group can carry two windows under one label shape. An
 * unlabelled, undurationed reading is the single anonymous window.
 */
const quotaWindowKey = (window: QuotaWindow): string =>
  `${window.limitType ?? ''}|${window.windowSeconds ?? ''}`;

/**
 * Fold one `quota` report into the session's per-window readings.
 *
 * Windows are independent facts (a short window nearly spent says nothing
 * about the weekly one), so the merge is per window, never wholesale. Within
 * a window the report is partial like `usage`: fields it does not carry must
 * not erase figures an earlier report established.
 */
function recordQuota(session: Session, incoming: QuotaWindow): void {
  const reported = definedFields(incoming);
  if (Object.keys(reported).length === 0) return;
  // A new array, never an in-place edit: a snapshot already handed to a
  // subscriber must not change under it when the next report lands.
  const windows = [...(session.quota ?? [])];
  const key = quotaWindowKey(incoming);
  const index = windows.findIndex((window) => quotaWindowKey(window) === key);
  const existing = index >= 0 ? windows[index] : undefined;
  const merged: QuotaWindow = { ...existing, ...reported } as QuotaWindow;
  // `reported` carries no `undefined`, so a report that omits `status` keeps
  // the window's earlier status instead of wiping it to `undefined`.
  merged.status = reported.status ?? existing?.status ?? 'allowed';
  if (index >= 0) windows[index] = merged;
  else windows.push(merged);
  session.quota = windows;
}

type Handler<T extends AgentEvent['type']> = (
  session: Session,
  event: Extract<AgentEvent, { type: T }>,
) => void;
/** Sentinel for agent events that do not change session state. */
const IGNORE_EVENT = (): void => {};
/**
 * Required handler per agent event type: adding a variant to the protocol fails
 * typecheck here until it is either handled or explicitly ignored.
 */
type Handlers = { [T in AgentEvent['type']]: Handler<T> | typeof IGNORE_EVENT };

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
        if (event.modes.current !== undefined) session.modeCurrent = event.modes.current;
        else delete session.modeCurrent;
        lifecycle.touch(session);
      }
    },

    'permission.request'(session, event) {
      addPendingAttention(session, event.request.id);
      if (session.state === 'working') lifecycle.setState(session, 'blocked');
    },

    error(session, event) {
      session.error = event.message;
    },

    commands(session, event) {
      // A REPLACEMENT list, so it is assigned wholesale — never merged.
      session.commands = deps.completeCommands?.(session, event.commands) ?? event.commands;
      bus.publishRuntime(
        { type: 'session.commands', sessionId: session.id, commands: session.commands },
        session.id,
      );
      lifecycle.touch(session);
    },

    config(session, event) {
      // A REPLACEMENT list, like `commands`: the harness owns the set and its values.
      session.configOptions = event.options;
      // The thought option doubles as the session's effort catalogue; one
      // shared projection keeps reducer reports and the setters in agreement.
      projectThoughtConfig(session, event.options);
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

    quota(session, event) {
      const { type: _type, ...window } = event;
      recordQuota(session, window);
    },

    'turn.completed'(session, event) {
      // An aborted turn has no authoritative final reading: harnesses commonly
      // emit their zero/default usage on `agent_settled(aborted)`. Live `usage`
      // frames from before the abort remain valid; this late report must not
      // replace the meter's last real measurement with zero.
      if (event.stopReason !== 'cancelled') recordUsage(session, event.usage);
      lifecycle.touch(session);
    },

    compaction(session, event) {
      if (event.status === 'completed') {
        if (event.tokensAfter !== undefined) {
          // A finished compaction is a fresh window reading: move the meter now
          // rather than waiting for the next turn's usage report.
          recordUsage(session, { contextTokens: event.tokensAfter });
        } else if (session.usage?.contextTokens !== undefined) {
          // No fresh reading arrived with it: the figure we hold measures the
          // PRE-compaction context and is known-stale from this moment. Clear
          // it (the window size survives — same model) until the next usage
          // report measures the compacted context. Keeping it would show the
          // old size climbing as the conversation continues.
          const { contextTokens: _stale, ...rest } = session.usage;
          if (Object.keys(rest).length === 0) delete session.usage;
          else session.usage = rest;
        }
      }
      lifecycle.touch(session);
    },

    // Deliberately session-state neutral; transcript/projection owns these.
    'turn.started': IGNORE_EVENT,
    'text.delta': IGNORE_EVENT,
    'thinking.delta': IGNORE_EVENT,
    'tool.call': IGNORE_EVENT,
    'tool.progress': IGNORE_EVENT,
    'tool.result': IGNORE_EVENT,
    diff: IGNORE_EVENT,
    'subagent.started': IGNORE_EVENT,
    'subagent.finished': IGNORE_EVENT,
    plan: IGNORE_EVENT,
    'task.started': IGNORE_EVENT,
    'task.updated': IGNORE_EVENT,
    'task.finished': IGNORE_EVENT,
    state: IGNORE_EVENT,
    notice: IGNORE_EVENT,
    retry: IGNORE_EVENT,
    raw: IGNORE_EVENT,
  };

  return (session, event) => {
    // The cast is the table's one unavoidable seam: TypeScript cannot correlate a
    // runtime key with the matching handler's parameter type.
    const handle = handlers[event.type] as
      | ((s: Session, e: AgentEvent) => void)
      | typeof IGNORE_EVENT
      | undefined;
    if (handle === undefined) return assertNever(event as never, 'unhandled agent event');
    if (handle === IGNORE_EVENT) return;
    handle(session, event);
  };
}
