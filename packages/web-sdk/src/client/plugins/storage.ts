import { getDefaultClientRuntime } from './legacy-runtime.ts';
import {
  createPluginSettingsAccessWithStore,
  type PluginSettingsAccess,
  type PluginSettingsStore,
} from './storage-core.ts';

export * from './storage-core.ts';

export function createPluginSettingsAccess(
  options: Omit<Parameters<typeof createPluginSettingsAccessWithStore>[0], 'settings'> & {
    readonly settings?: PluginSettingsStore;
  },
): PluginSettingsAccess {
  return createPluginSettingsAccessWithStore({
    ...options,
    settings: options.settings ?? getDefaultClientRuntime().settings,
  });
}

export function hydratePluginSettings(pluginId: string, settings: unknown): void {
  getDefaultClientRuntime().settings.hydrate(pluginId, settings);
}
