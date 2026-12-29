/**
 * Per-plugin Auto mode, owned by the host.
 *
 * Deliberately not stored in `plugin_kv` or plugin settings: a plugin can write its own KV and
 * settings, and must never be able to switch itself to Auto. This file lives in the state
 * directory, written only by the host route that the user calls.
 */

import { readJsonFile, writeJsonAtomic } from '@dirijen/platform';
import { isPluginAutoMode, type PluginAutoMode } from '@dirijen/web-sdk';

export interface PluginAutoModeStore {
  /** `mention` when nothing is saved. */
  get(pluginId: string): PluginAutoMode;
  /** Plugins currently set to something other than `mention`. */
  all(): ReadonlyMap<string, PluginAutoMode>;
  set(pluginId: string, mode: PluginAutoMode): Promise<void>;
  /** Digest of the card index last sent to a session, so an unchanged index is not repeated. */
  indexSent(sessionId: string): string | undefined;
  markIndexSent(sessionId: string, digest: string | undefined): void;
  /** Forget what a session was sent (after compaction or close). */
  resetIndex(sessionId: string): void;
}

export const PLUGIN_AUTO_MODES_FILE = 'plugin-auto-modes.json';

function decode(raw: unknown): Map<string, PluginAutoMode> {
  const modes = new Map<string, PluginAutoMode>();
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return modes;
  for (const [id, mode] of Object.entries(raw)) {
    if (isPluginAutoMode(mode) && mode !== 'mention') modes.set(id, mode);
  }
  return modes;
}

/** `path` undefined keeps modes in memory only (tests, embedded hosts). */
export async function createPluginAutoModeStore(path: string | undefined): Promise<PluginAutoModeStore> {
  let modes = new Map<string, PluginAutoMode>();
  if (path !== undefined) {
    try {
      modes = decode(await readJsonFile(path));
    } catch {
      modes = new Map();
    }
  }
  const sent = new Map<string, string>();
  return {
    indexSent: (sessionId) => sent.get(sessionId),
    markIndexSent(sessionId, digest) {
      if (digest === undefined) sent.delete(sessionId);
      else sent.set(sessionId, digest);
    },
    resetIndex: (sessionId) => {
      sent.delete(sessionId);
    },
    get: (pluginId) => modes.get(pluginId) ?? 'mention',
    all: () => modes,
    async set(pluginId, mode) {
      const next = new Map(modes);
      if (mode === 'mention') next.delete(pluginId);
      else next.set(pluginId, mode);
      if (path !== undefined) await writeJsonAtomic(path, Object.fromEntries(next));
      modes = next;
    },
  };
}
