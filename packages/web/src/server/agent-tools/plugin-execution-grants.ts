/**
 * Three-bucket fail-closed plugin execution authorization store.
 *
 * Buckets:
 *  - `activeTurns`: grants for the currently running turn (cleared on turn end)
 *  - `queuedTurns`: grants for accepted-but-not-started turns (promoted FIFO on
 *    `prompt.submitted`, isolated from `isAuthorized()` until then, including
 *    any session pins requested by that queued prompt)
 *  - `sessionPins`: plugin-scoped grants explicitly pinned for the session
 *
 * Grants are populated solely from server-validated composer references; every
 * lookup merges `activeTurns` and `sessionPins` for the session. Mode is tracked
 * per tool so a broad `read-write` mention can never widen a narrower
 * `read-only` grant on another tool.
 */

import {
  type PLUGIN_NOT_MENTIONED_CODE,
  type PLUGIN_TOOL_NOT_AUTHORIZED_CODE,
  type PluginExecutionGrant,
  pluginNotMentionedError,
  pluginToolNotAuthorizedError,
} from '@dirijen/web-sdk';

export interface PluginGrantRollback {
  rollback(): void;
}

export type PluginGrantDecision =
  | { readonly allowed: true }
  | {
      readonly allowed: false;
      readonly code: typeof PLUGIN_NOT_MENTIONED_CODE | typeof PLUGIN_TOOL_NOT_AUTHORIZED_CODE;
      readonly message: string;
      readonly nextStep: string;
    };

export type PluginGrantMode = 'read-write' | 'read-only';

export interface EffectivePluginGrant {
  readonly tools: readonly string[];
  readonly mode: PluginGrantMode;
  /** Per-tool modes when grants mix read-only and read-write tools. */
  readonly toolModes: ReadonlyMap<string, PluginGrantMode>;
}

export interface PluginExecutionGrantStore {
  /** Stage the active turn grants; rollback restores the previous active grant map. */
  stageTurn(sessionId: string, grants: readonly PluginExecutionGrant[]): PluginGrantRollback;
  /** Queue grants for a prompt accepted behind a busy turn; rollback removes the entry. */
  enqueueTurn(
    sessionId: string,
    requestId: string,
    grants: readonly PluginExecutionGrant[],
    pins?: readonly PluginExecutionGrant[],
  ): PluginGrantRollback;
  /** Merge grants into the running turn (e.g. a steer with new mentions). */
  mergeIntoActiveTurn(sessionId: string, grants: readonly PluginExecutionGrant[]): void;
  /** Capture active-turn grants for manual rollback around a steer merge. */
  snapshotActiveTurn(sessionId: string): PluginGrantRollback;
  /** Capture session pins for manual rollback around a prompt submit. */
  snapshotSessionPins(sessionId: string): PluginGrantRollback;
  /** Promote the oldest queued turn (or a matching requestId) into the active turn. */
  promoteQueuedTurn(sessionId: string, requestId?: string): boolean;
  /** Pin a plugin grant for the whole session (merged/deduped by plugin id). */
  pinForSession(sessionId: string, grant: PluginExecutionGrant): void;
  unpinForSession(sessionId: string, pluginId: string): void;
  /** Clear the active turn grants while keeping session pins and queued turns. */
  clearTurn(sessionId: string): void;
  /** Clear session pins (for example after compaction) without touching active turns. */
  clearSessionPins(sessionId: string): void;
  /** True when the session has an active (non-queued) turn grant map. */
  hasActiveTurn(sessionId: string): boolean;
  /** Clear every bucket for a session (close/delete/compaction/teardown). */
  clearSession(sessionId: string): void;
  /** Remove plugin grants from every bucket across every session. */
  evictPlugin(pluginId: string): void;
  effectiveGrant(sessionId: string, pluginId: string): EffectivePluginGrant | undefined;
  isPluginMentioned(sessionId: string, pluginId: string): boolean;
  isAuthorized(sessionId: string, pluginId: string, toolName: string, readOnly: boolean): PluginGrantDecision;
}

const ID_PATTERN = /^[a-z][a-z0-9-]{0,63}$/;
const TOOL_PATTERN = /^[A-Za-z][A-Za-z0-9._:-]{0,127}$/;

type ToolModes = Map<string, PluginGrantMode>;
type GrantMap = Map<string, ToolModes>;

interface QueuedTurn {
  readonly requestId: string;
  readonly grants: GrantMap;
  readonly pins: GrantMap;
}

function emptyGrantMap(): GrantMap {
  return new Map();
}

function cloneToolModes(source: ToolModes): ToolModes {
  return new Map(source);
}

function cloneGrantMap(source: GrantMap): GrantMap {
  const copy = new Map<string, ToolModes>();
  for (const [id, tools] of source) copy.set(id, cloneToolModes(tools));
  return copy;
}

function sanitizeId(raw: string): string | undefined {
  const trimmed = raw.trim();
  return ID_PATTERN.test(trimmed) ? trimmed : undefined;
}

function grantModes(grant: PluginExecutionGrant): ToolModes {
  const modes = new Map<string, PluginGrantMode>();
  const mode: PluginGrantMode = grant.mode === 'read-only' ? 'read-only' : 'read-write';
  for (const tool of grant.tools) {
    if (typeof tool !== 'string') continue;
    const trimmed = tool.trim();
    if (TOOL_PATTERN.test(trimmed)) modes.set(trimmed, mode);
  }
  return modes;
}

/** Union tool sets; when modes conflict, the narrowest (read-only) wins. */
function unionToolModes(target: ToolModes, source: ToolModes): void {
  for (const [tool, mode] of source) {
    const existing = target.get(tool);
    target.set(tool, existing === 'read-only' || mode === 'read-only' ? 'read-only' : 'read-write');
  }
}

function mergeGrantMap(target: GrantMap, source: GrantMap): void {
  for (const [pluginId, modes] of source) {
    const existing = target.get(pluginId);
    if (existing === undefined) target.set(pluginId, cloneToolModes(modes));
    else unionToolModes(existing, modes);
  }
}

function mergeGrantInto(map: GrantMap, grant: PluginExecutionGrant): void {
  const pluginId = sanitizeId(grant.pluginId);
  if (pluginId === undefined) return;
  const modes = grantModes(grant);
  const existing = map.get(pluginId);
  if (existing === undefined) map.set(pluginId, modes);
  else unionToolModes(existing, modes);
}

function buildGrantMap(grants: readonly PluginExecutionGrant[]): GrantMap {
  const map = emptyGrantMap();
  for (const grant of grants) mergeGrantInto(map, grant);
  return map;
}

function toEffective(
  active: ToolModes | undefined,
  pinned: ToolModes | undefined,
): EffectivePluginGrant | undefined {
  if (active === undefined && pinned === undefined) return undefined;
  const toolModes = new Map<string, PluginGrantMode>();
  if (active !== undefined) unionToolModes(toolModes, active);
  if (pinned !== undefined) unionToolModes(toolModes, pinned);
  const mode: PluginGrantMode =
    toolModes.size > 0 && [...toolModes.values()].includes('read-write') ? 'read-write' : 'read-only';
  return { tools: [...toolModes.keys()], mode, toolModes };
}

export function createPluginExecutionGrantStore(): PluginExecutionGrantStore {
  const activeTurns = new Map<string, GrantMap>();
  const queuedTurns = new Map<string, QueuedTurn[]>();
  const sessionPins = new Map<string, GrantMap>();

  const effective = (sessionId: string, pluginId: string): EffectivePluginGrant | undefined =>
    toEffective(activeTurns.get(sessionId)?.get(pluginId), sessionPins.get(sessionId)?.get(pluginId));

  const applyPins = (sessionId: string, pins: GrantMap): void => {
    if (pins.size === 0) return;
    let map = sessionPins.get(sessionId);
    if (map === undefined) {
      map = emptyGrantMap();
      sessionPins.set(sessionId, map);
    }
    mergeGrantMap(map, pins);
  };

  return {
    stageTurn(sessionId, grants) {
      const previous = activeTurns.get(sessionId);
      const snapshot = previous === undefined ? undefined : cloneGrantMap(previous);
      activeTurns.set(sessionId, buildGrantMap(grants));
      return {
        rollback() {
          if (snapshot === undefined) activeTurns.delete(sessionId);
          else activeTurns.set(sessionId, cloneGrantMap(snapshot));
        },
      };
    },

    enqueueTurn(sessionId, requestId, grants, pins = []) {
      const entry: QueuedTurn = {
        requestId,
        grants: buildGrantMap(grants),
        pins: buildGrantMap(pins),
      };
      let queue = queuedTurns.get(sessionId);
      if (queue === undefined) {
        queue = [];
        queuedTurns.set(sessionId, queue);
      }
      queue.push(entry);
      return {
        rollback() {
          const current = queuedTurns.get(sessionId);
          if (current === undefined) return;
          const index = current.indexOf(entry);
          if (index >= 0) current.splice(index, 1);
          if (current.length === 0) queuedTurns.delete(sessionId);
        },
      };
    },

    mergeIntoActiveTurn(sessionId, grants) {
      let map = activeTurns.get(sessionId);
      if (map === undefined) {
        map = emptyGrantMap();
        activeTurns.set(sessionId, map);
      }
      for (const grant of grants) mergeGrantInto(map, grant);
    },

    snapshotActiveTurn(sessionId) {
      const current = activeTurns.get(sessionId);
      const snapshot = current === undefined ? undefined : cloneGrantMap(current);
      return {
        rollback() {
          if (snapshot === undefined) activeTurns.delete(sessionId);
          else activeTurns.set(sessionId, cloneGrantMap(snapshot));
        },
      };
    },

    snapshotSessionPins(sessionId) {
      const current = sessionPins.get(sessionId);
      const snapshot = current === undefined ? undefined : cloneGrantMap(current);
      return {
        rollback() {
          if (snapshot === undefined) sessionPins.delete(sessionId);
          else sessionPins.set(sessionId, cloneGrantMap(snapshot));
        },
      };
    },

    promoteQueuedTurn(sessionId, requestId) {
      const queue = queuedTurns.get(sessionId);
      if (queue === undefined || queue.length === 0) return false;
      const index = requestId === undefined ? 0 : queue.findIndex((entry) => entry.requestId === requestId);
      if (index < 0) return false;
      const [entry] = queue.splice(index, 1);
      if (queue.length === 0) queuedTurns.delete(sessionId);
      if (entry === undefined) return false;
      activeTurns.set(sessionId, cloneGrantMap(entry.grants));
      applyPins(sessionId, entry.pins);
      return true;
    },

    pinForSession(sessionId, grant) {
      let map = sessionPins.get(sessionId);
      if (map === undefined) {
        map = emptyGrantMap();
        sessionPins.set(sessionId, map);
      }
      mergeGrantInto(map, grant);
    },

    unpinForSession(sessionId, pluginId) {
      const map = sessionPins.get(sessionId);
      if (map === undefined) return;
      map.delete(pluginId);
      if (map.size === 0) sessionPins.delete(sessionId);
    },

    clearTurn(sessionId) {
      activeTurns.delete(sessionId);
    },

    clearSessionPins(sessionId) {
      sessionPins.delete(sessionId);
    },

    hasActiveTurn(sessionId) {
      return activeTurns.has(sessionId);
    },

    clearSession(sessionId) {
      activeTurns.delete(sessionId);
      queuedTurns.delete(sessionId);
      sessionPins.delete(sessionId);
    },

    evictPlugin(pluginId) {
      for (const [sessionId, map] of activeTurns) {
        if (map.delete(pluginId) && map.size === 0) activeTurns.delete(sessionId);
      }
      for (const [sessionId, pins] of sessionPins) {
        if (pins.delete(pluginId) && pins.size === 0) sessionPins.delete(sessionId);
      }
      for (const [, queue] of queuedTurns) {
        for (const entry of queue) {
          entry.grants.delete(pluginId);
          entry.pins.delete(pluginId);
        }
      }
    },

    effectiveGrant(sessionId, pluginId) {
      return effective(sessionId, pluginId);
    },

    isPluginMentioned(sessionId, pluginId) {
      return effective(sessionId, pluginId) !== undefined;
    },

    isAuthorized(sessionId, pluginId, toolName, readOnly) {
      const grant = effective(sessionId, pluginId);
      if (grant === undefined) {
        return { allowed: false, ...pluginNotMentionedError(pluginId) };
      }
      const mode = grant.toolModes.get(toolName);
      if (mode === undefined) {
        return {
          allowed: false,
          ...pluginToolNotAuthorizedError(pluginId, toolName, 'tool not listed in the mention'),
        };
      }
      if (mode === 'read-only' && !readOnly) {
        return {
          allowed: false,
          ...pluginToolNotAuthorizedError(pluginId, toolName, 'read-only mention mode'),
        };
      }
      return { allowed: true };
    },
  };
}
