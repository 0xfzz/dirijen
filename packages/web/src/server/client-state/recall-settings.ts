/**
 * Recall configuration lifecycle for client state: tolerant load from SQLite
 * with legacy sidecar migration, and normalized writes back to the active
 * storage backend.
 */

import { readJsonFile, writeJsonAtomic } from '@dirijen/platform';
import type { RecallConfig } from '@dirijen/protocol';
import { normalizeRecallConfig, sanitizeStoredRecallConfig } from '../state/recall-config.ts';
import type { StateStore } from '../state/store.ts';

export interface RecallConfigStore {
  get(): RecallConfig;
  set(config: RecallConfig): Promise<RecallConfig>;
}

export interface RecallConfigStoreOptions {
  readonly stateDir?: string | undefined;
  readonly recallConfigFile?: string | undefined;
}

export async function createRecallConfigStore(
  store: StateStore,
  options: RecallConfigStoreOptions,
): Promise<RecallConfigStore> {
  const { stateDir, recallConfigFile } = options;
  let recallConfig: RecallConfig = {};
  const loadLegacyRecallConfig = async (): Promise<RecallConfig | null> => {
    if (recallConfigFile === undefined) return null;
    try {
      const raw: unknown = await readJsonFile(recallConfigFile);
      const decoded = sanitizeStoredRecallConfig(raw);
      // Migrate the legacy sidecar into SQLite when the state store supports it.
      if (store.saveRecallConfig !== undefined) {
        await store.saveRecallConfig(decoded).catch(() => undefined);
      }
      return decoded;
    } catch {
      return null;
    }
  };
  if (store.loadRecallConfig !== undefined) {
    try {
      const stored = await store.loadRecallConfig();
      if (stored !== null) {
        recallConfig = stored;
      } else {
        const legacy = await loadLegacyRecallConfig();
        if (legacy !== null) recallConfig = legacy;
      }
    } catch {
      const legacy = await loadLegacyRecallConfig();
      if (legacy !== null) recallConfig = legacy;
    }
  } else {
    const legacy = await loadLegacyRecallConfig();
    if (legacy !== null) recallConfig = legacy;
  }

  return {
    get: () => ({ ...recallConfig }),
    async set(config) {
      const next = normalizeRecallConfig(config);
      recallConfig = next;
      if (store.saveRecallConfig !== undefined && stateDir !== undefined) {
        await store.saveRecallConfig(next);
      } else if (recallConfigFile !== undefined) {
        await writeJsonAtomic(recallConfigFile, next, { indent: 0, newline: false });
      }
      return { ...next };
    },
  };
}
