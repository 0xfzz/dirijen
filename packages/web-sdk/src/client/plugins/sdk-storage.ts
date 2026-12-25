import { pickPluginKvPort, pickPluginSettingsPort } from '../api/plugins.ts';
import type { SdkFactoryContext } from './sdk-build.ts';
import {
  createPluginSettingsAccessWithStore,
  createPluginStorageAccess,
  type PluginSettingsAccess,
  type PluginStorageAccess,
} from './storage-core.ts';

/** Settings + durable KV namespace factories wired to narrow `PluginsApi` ports. */
export function createStorageApi(ctx: SdkFactoryContext): {
  readonly settings: PluginSettingsAccess;
  readonly storage: PluginStorageAccess;
} {
  const client = ctx.resolvedClient;
  const kvPort = pickPluginKvPort(client);
  const settingsPort = pickPluginSettingsPort(client);
  const portSlices = {
    ...(kvPort ?? {}),
    ...(settingsPort ?? {}),
  };
  const hasPorts = kvPort !== undefined || settingsPort !== undefined;
  const settings = createPluginSettingsAccessWithStore({
    pluginId: ctx.pluginId,
    settings: ctx.runtime.settings,
    ...(hasPorts ? { plugins: portSlices } : {}),
    ...(client !== undefined ? { client } : {}),
    ...(ctx.eventsHub !== undefined ? { events: ctx.eventsHub } : {}),
    registerDisposer: ctx.track,
  });
  const storage = createPluginStorageAccess({
    pluginId: ctx.pluginId,
    allowedRemote: () => ctx.gate.allowsFeature('storage.remote'),
    ...(hasPorts ? { plugins: portSlices } : {}),
    ...(client !== undefined ? { client } : {}),
    ...(ctx.eventsHub !== undefined ? { events: ctx.eventsHub } : {}),
    localStorage: ctx.runtime.storage,
    registerDisposer: ctx.track,
  });
  return { settings, storage };
}
