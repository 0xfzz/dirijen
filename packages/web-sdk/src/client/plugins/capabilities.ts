import type { PluginCapability } from '../../plugins/manifest.ts';
import { getDefaultClientRuntime } from './legacy-runtime.ts';

export * from './capabilities-core.ts';

/** Record a plugin's effective grants; the returned disposer clears them. */
export function setClientPluginCapabilities(
  pluginId: string,
  capabilities: readonly PluginCapability[],
): () => void {
  return getDefaultClientRuntime().capabilities.set(pluginId, capabilities);
}

export function getClientPluginCapabilities(
  pluginId: string | undefined,
): ReadonlySet<PluginCapability> | undefined {
  return getDefaultClientRuntime().capabilities.get(pluginId);
}
