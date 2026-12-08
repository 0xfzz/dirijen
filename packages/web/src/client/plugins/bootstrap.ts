import type { PluginCapability } from '@dirijen/web-sdk';
import { type ClientPluginSdk, type PluginsApi, setClientPluginCapabilities } from '@dirijen/web-sdk/client';
import type { PluginBootstrapResponse } from '@dirijen/web-sdk/contracts';
import { setPluginUiHandlers } from '@dirijen/web-sdk/ui';

export interface BootstrapPluginResult {
  readonly id: string;
  readonly ok: boolean;
  readonly error?: string;
}

type PluginDispose = () => void;
const activePluginDisposers = new Map<string, PluginDispose[]>();

export function isBrowserSafeMode(): boolean {
  if (typeof window === 'undefined') return false;
  return new URLSearchParams(window.location.search).get('safeMode') === '1';
}

export function disposePluginClient(pluginId: string): void {
  const disposers = activePluginDisposers.get(pluginId);
  if (disposers !== undefined) {
    for (const fn of [...disposers].reverse()) {
      try {
        fn();
      } catch {
        // Best-effort cleanup of plugin registrations.
      }
    }
    activePluginDisposers.delete(pluginId);
  }
  if (typeof document !== 'undefined') {
    for (const node of document.querySelectorAll(`link[data-plugin="${CSS.escape(pluginId)}"]`)) {
      node.remove();
    }
  }
}

/**
 * Effective grants for every plugin, from the control-plane list. `grantedCaps`
 * is the host-filtered set (server `trust.ts`); the browser must enforce that,
 * not the manifest's raw `capabilities`.
 */
async function fetchGrantedCapabilities(
  client: Pick<PluginsApi, 'list'>,
): Promise<Map<string, readonly PluginCapability[]>> {
  const body = await client.list();
  const grants = new Map<string, readonly PluginCapability[]>();
  for (const plugin of body.plugins) {
    grants.set(plugin.id, plugin.grantedCaps ?? plugin.capabilities ?? []);
  }
  return grants;
}

export async function bootstrapPlugins(options: {
  readonly client: PluginsApi;
  readonly sdkFactory: (pluginId: string) => ClientPluginSdk;
  readonly safeMode?: boolean;
}): Promise<BootstrapPluginResult[]> {
  setPluginUiHandlers({
    onDisablePlugin: async (pluginId) => {
      disposePluginClient(pluginId);
      await options.client.disable(pluginId);
    },
  });

  const safeMode = options.safeMode ?? isBrowserSafeMode();

  let bootstrap: PluginBootstrapResponse;
  let grants: Map<string, readonly PluginCapability[]>;
  try {
    [bootstrap, grants] = await Promise.all([
      options.client.bootstrap({ safeMode }),
      fetchGrantedCapabilities(options.client),
    ]);
  } catch (error) {
    return [{ id: '<bootstrap>', ok: false, error: error instanceof Error ? error.message : String(error) }];
  }

  const results: BootstrapPluginResult[] = [];
  const effectiveSafeMode = safeMode || bootstrap.safeMode === true;

  for (const plugin of bootstrap.plugins ?? []) {
    disposePluginClient(plugin.id);
    if (effectiveSafeMode && plugin.layer !== 'builtin') {
      continue;
    }
    try {
      const disposers: PluginDispose[] = [];
      const capabilities = plugin.grantedCaps ?? grants.get(plugin.id) ?? plugin.capabilities ?? [];
      disposers.push(setClientPluginCapabilities(plugin.id, capabilities));
      if (plugin.stylesUrl !== undefined) {
        const link = document.createElement('link');
        link.rel = 'stylesheet';
        link.href = plugin.stylesUrl;
        link.dataset.plugin = plugin.id;
        document.head.appendChild(link);
      }
      if (plugin.clientUrl !== undefined) {
        const { ensureHostGlobals } = await import('./host-globals.ts');
        ensureHostGlobals();
        const module = (await import(/* @vite-ignore */ plugin.clientUrl)) as {
          default?: { activate?: (sdk: ClientPluginSdk) => unknown };
          activate?: (sdk: ClientPluginSdk) => unknown;
        };
        const activate = module.activate ?? module.default?.activate;
        if (typeof activate === 'function') {
          const sdk = options.sdkFactory(plugin.id);
          disposers.push(() => sdk.disposeAll());
          const maybeDispose = await activate(sdk);
          if (typeof maybeDispose === 'function') {
            disposers.push(maybeDispose as PluginDispose);
          }
        }
      }
      activePluginDisposers.set(plugin.id, disposers);
      results.push({ id: plugin.id, ok: true });
    } catch (error) {
      results.push({
        id: plugin.id,
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
  return results;
}
