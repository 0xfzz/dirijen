/**
 * Per-runtime client plugin capability grant store.
 *
 * Effective grants come from the host control plane; each runtime keeps its own
 * map so two hosts/SSR requests never share authorization state. The exported
 * `setClientPluginCapabilities` / `getClientPluginCapabilities` functions are
 * temporary wrappers over the installed default runtime.
 */

import type { PluginCapability } from '../../plugins/manifest.ts';

export interface PluginCapabilityStore {
  /** Record a plugin's effective grants; the returned disposer restores the previous set. */
  set(pluginId: string, capabilities: readonly PluginCapability[]): () => void;
  get(pluginId: string | undefined): ReadonlySet<PluginCapability> | undefined;
  dispose(): void;
}

export function createPluginCapabilityStore(): PluginCapabilityStore {
  const grants = new Map<string, ReadonlySet<PluginCapability>>();
  return {
    set(pluginId, capabilities) {
      const previous = grants.get(pluginId);
      grants.set(pluginId, new Set(capabilities));
      return () => {
        if (previous === undefined) grants.delete(pluginId);
        else grants.set(pluginId, previous);
      };
    },
    get(pluginId) {
      return pluginId === undefined ? undefined : grants.get(pluginId);
    },
    dispose() {
      grants.clear();
    },
  };
}
