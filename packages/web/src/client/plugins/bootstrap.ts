import type { PluginCapability, StreamItem } from '@dirijen/web-sdk';
import {
  type ClientPluginSdk,
  hydratePluginSettings,
  type PluginsApi,
  setClientPluginCapabilities,
} from '@dirijen/web-sdk/client';
import type { PluginBootstrapEntry, PluginBootstrapResponse } from '@dirijen/web-sdk/contracts';
import { setPluginUiHandlers } from '@dirijen/web-sdk/ui';

export interface BootstrapPluginResult {
  readonly id: string;
  readonly ok: boolean;
  readonly error?: string;
}

type PluginDispose = () => void;
const activePluginDisposers = new Map<string, PluginDispose[]>();
const activePluginRevs = new Map<string, string>();
let activationEpoch = 0;

function withRevision(url: string, rev: string | undefined): string {
  if (rev === undefined || rev === '' || url.startsWith('data:') || url.startsWith('blob:')) return url;
  const sep = url.includes('?') ? '&' : '?';
  return `${url}${sep}rev=${encodeURIComponent(rev)}`;
}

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
  activePluginRevs.delete(pluginId);
  if (typeof document !== 'undefined') {
    for (const node of document.querySelectorAll(`link[data-plugin="${CSS.escape(pluginId)}"]`)) {
      node.remove();
    }
  }
}

export function disposeAllPluginClients(): void {
  for (const id of [...activePluginDisposers.keys()]) {
    disposePluginClient(id);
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

async function activatePluginEntry(
  plugin: PluginBootstrapEntry,
  grants: ReadonlyMap<string, readonly PluginCapability[]>,
  sdkFactory: (pluginId: string, entry: PluginBootstrapEntry) => ClientPluginSdk,
  fallbackBump: string,
): Promise<BootstrapPluginResult> {
  disposePluginClient(plugin.id);
  const effectiveRev = plugin.rev ?? fallbackBump;
  try {
    const disposers: PluginDispose[] = [];
    const capabilities = plugin.grantedCaps ?? grants.get(plugin.id) ?? plugin.capabilities ?? [];
    disposers.push(setClientPluginCapabilities(plugin.id, capabilities));
    hydratePluginSettings(plugin.id, plugin.settings);
    if (plugin.stylesUrl !== undefined && typeof document !== 'undefined') {
      const link = document.createElement('link');
      link.rel = 'stylesheet';
      link.href = withRevision(plugin.stylesUrl, effectiveRev);
      link.dataset['plugin'] = plugin.id;
      document.head.appendChild(link);
    }
    if (plugin.clientUrl !== undefined) {
      const { ensureHostGlobals } = await import('./host-globals.ts');
      ensureHostGlobals();
      const module = (await import(/* @vite-ignore */ withRevision(plugin.clientUrl, effectiveRev))) as {
        default?: { activate?: (sdk: ClientPluginSdk) => unknown };
        activate?: (sdk: ClientPluginSdk) => unknown;
      };
      const activate = module.activate ?? module.default?.activate;
      if (typeof activate === 'function') {
        const sdk = sdkFactory(plugin.id, plugin);
        disposers.push(() => sdk.disposeAll());
        const maybeDispose = await activate(sdk);
        if (typeof maybeDispose === 'function') {
          disposers.push(maybeDispose as PluginDispose);
        }
      }
    }
    activePluginDisposers.set(plugin.id, disposers);
    if (effectiveRev !== '') activePluginRevs.set(plugin.id, effectiveRev);
    return { id: plugin.id, ok: true };
  } catch (error) {
    return {
      id: plugin.id,
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

export async function bootstrapPlugins(options: {
  readonly client: PluginsApi;
  readonly sdkFactory: (pluginId: string, entry?: PluginBootstrapEntry) => ClientPluginSdk;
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
  const activeEntries = (bootstrap.plugins ?? []).filter(
    (plugin) => !(effectiveSafeMode && plugin.layer !== 'builtin'),
  );
  const activeIds = new Set(activeEntries.map((plugin) => plugin.id));

  for (const id of [...activePluginDisposers.keys()]) {
    if (!activeIds.has(id)) {
      disposePluginClient(id);
    }
  }

  activationEpoch += 1;
  const fallbackBump = activationEpoch > 1 ? String(activationEpoch) : '';

  for (const plugin of activeEntries) {
    results.push(await activatePluginEntry(plugin, grants, options.sdkFactory, fallbackBump));
  }
  return results;
}

/**
 * Subscribe to server `plugin.lifecycle` SSE frames so enabling, disabling,
 * installing, uninstalling, or reordering plugins applies live across open tabs
 * without requiring a browser refresh.
 */
export function startPluginLifecycleSync(options: {
  readonly client: PluginsApi;
  readonly sdkFactory: (pluginId: string, entry?: PluginBootstrapEntry) => ClientPluginSdk;
  readonly events: { readonly subscribe: (listener: (item: StreamItem) => void) => () => void };
  readonly safeMode?: boolean;
}): () => void {
  let queue: Promise<void> = Promise.resolve();
  let stopped = false;

  const unsubscribe = options.events.subscribe((item) => {
    if (stopped || item.stream !== 'plugin' || item.event.type !== 'plugin.lifecycle') return;
    const data = (item.event.data ?? {}) as {
      readonly action?: string;
      readonly pluginId?: string;
    };
    const action = data.action;
    const targetId = data.pluginId ?? item.pluginId;

    queue = queue
      .then(async () => {
        if (stopped) return;
        if (action === 'disabled' || action === 'uninstalled') {
          if (targetId) disposePluginClient(targetId);
          return;
        }
        if (
          action === 'enabled' ||
          action === 'installed' ||
          action === 'reloaded' ||
          action === 'reordered'
        ) {
          await bootstrapPlugins({
            client: options.client,
            sdkFactory: options.sdkFactory,
            ...(options.safeMode !== undefined ? { safeMode: options.safeMode } : {}),
          });
        }
      })
      .catch(() => {
        // Keep the lifecycle queue alive across transient fetch errors.
      });
  });

  return () => {
    stopped = true;
    unsubscribe();
  };
}
