/**
 * OpenUI configuration lifecycle for client state: tolerant load from SQLite
 * (`web_settings.openui_config`), defaulting to disabled (opt-in).
 */

import type { OpenUiConfig } from '@dirijen/web-sdk';
import { DEFAULT_OPENUI_CONFIG, normalizeOpenUiConfig } from '../state/openui-config.ts';
import type { StateStore } from '../state/store.ts';

export interface OpenUiConfigStore {
  get(): OpenUiConfig;
  set(config: OpenUiConfig): Promise<OpenUiConfig>;
}

export async function createOpenUiConfigStore(store: StateStore): Promise<OpenUiConfigStore> {
  let config: OpenUiConfig = { ...DEFAULT_OPENUI_CONFIG };
  if (store.loadOpenUiConfig !== undefined) {
    try {
      const stored = await store.loadOpenUiConfig();
      if (stored !== null) config = normalizeOpenUiConfig(stored);
    } catch {
      config = { ...DEFAULT_OPENUI_CONFIG };
    }
  }

  return {
    get: () => ({ ...config }),
    async set(nextInput) {
      const next = normalizeOpenUiConfig(nextInput);
      if (store.saveOpenUiConfig !== undefined) {
        await store.saveOpenUiConfig(next);
      }
      config = next;
      return { ...next };
    },
  };
}
