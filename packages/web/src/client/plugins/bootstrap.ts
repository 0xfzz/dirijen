import type { PluginCapability, StreamItem } from '@dirijen/web-sdk';
import {
  type ClientPluginSdk,
  type ClientRuntime,
  describeError,
  hydratePluginSettings,
  type PluginsApi,
  setClientPluginCapabilities,
} from '@dirijen/web-sdk/client';
import type { PluginBootstrapEntry, PluginBootstrapResponse } from '@dirijen/web-sdk/contracts';
import { setPluginUiHandlers } from '@dirijen/web-sdk/ui';
import {
  activeBootstrapEntries,
  effectivePluginCapabilities,
  fallbackBumpForEpoch,
  lifecycleActionDecision,
  lifecycleTargetId,
  pluginsToDispose,
  withRevision,
} from './plugin-bootstrap-policy.ts';
import { browserPluginDom, type PluginDomPort } from './plugin-dom.ts';

export interface BootstrapPluginResult {
  readonly id: string;
  readonly ok: boolean;
  readonly error?: string;
}

type PluginDispose = () => void;
const activePluginDisposers = new Map<string, PluginDispose[]>();
const activePluginRevs = new Map<string, string>();
let activationEpoch = 0;

type BootstrapClient = {
  readonly list: PluginsApi['list'];
  readonly disable: PluginsApi['disable'];
  readonly pluginBootstrap: NonNullable<PluginsApi['pluginBootstrap']>;
};

export function isBrowserSafeMode(dom: PluginDomPort = browserPluginDom): boolean {
  return dom.isBrowserSafeMode();
}

export function disposePluginClient(pluginId: string, dom: PluginDomPort = browserPluginDom): void {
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
  dom.removeStyleLinks(pluginId);
}

export function disposeAllPluginClients(dom: PluginDomPort = browserPluginDom): void {
  for (const id of [...activePluginDisposers.keys()]) {
    disposePluginClient(id, dom);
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
    grants.set(plugin.id, effectivePluginCapabilities(plugin, undefined, plugin.id));
  }
  return grants;
}

async function activatePluginEntry(
  plugin: PluginBootstrapEntry,
  grants: ReadonlyMap<string, readonly PluginCapability[]>,
  sdkFactory: (pluginId: string, entry: PluginBootstrapEntry) => ClientPluginSdk,
  fallbackBump: string,
  dom: PluginDomPort,
  runtime?: ClientRuntime,
): Promise<BootstrapPluginResult> {
  disposePluginClient(plugin.id, dom);
  const effectiveRev = plugin.rev ?? fallbackBump;
  try {
    const disposers: PluginDispose[] = [];
    const capabilities = effectivePluginCapabilities(plugin, grants, plugin.id);
    disposers.push(
      runtime !== undefined
        ? runtime.capabilities.set(plugin.id, capabilities)
        : setClientPluginCapabilities(plugin.id, capabilities),
    );
    if (runtime !== undefined) runtime.settings.hydrate(plugin.id, plugin.settings);
    else hydratePluginSettings(plugin.id, plugin.settings);
    if (plugin.stylesUrl !== undefined) {
      dom.appendStyleLink(plugin.id, withRevision(plugin.stylesUrl, effectiveRev));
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
      error: describeError(error),
    };
  }
}

export async function bootstrapPlugins(options: {
  readonly client: BootstrapClient;
  readonly sdkFactory: (pluginId: string, entry?: PluginBootstrapEntry) => ClientPluginSdk;
  readonly safeMode?: boolean;
  readonly runtime?: ClientRuntime;
  readonly dom?: PluginDomPort;
}): Promise<BootstrapPluginResult[]> {
  const dom = options.dom ?? browserPluginDom;
  const handlers = {
    onDisablePlugin: async (pluginId: string) => {
      disposePluginClient(pluginId, dom);
      await options.client.disable(pluginId);
    },
  };
  if (options.runtime !== undefined) options.runtime.errors.setHandlers(handlers);
  else setPluginUiHandlers(handlers);

  const safeMode = options.safeMode ?? isBrowserSafeMode(dom);

  let bootstrap: PluginBootstrapResponse;
  let grants: Map<string, readonly PluginCapability[]>;
  try {
    [bootstrap, grants] = await Promise.all([
      options.client.pluginBootstrap({ safeMode }),
      fetchGrantedCapabilities(options.client),
    ]);
  } catch (error) {
    return [{ id: '<bootstrap>', ok: false, error: describeError(error) }];
  }

  const results: BootstrapPluginResult[] = [];
  const activeEntries = activeBootstrapEntries(bootstrap, safeMode);
  const activeIds = activeEntries.map((plugin) => plugin.id);

  for (const id of pluginsToDispose([...activePluginDisposers.keys()], activeIds)) {
    disposePluginClient(id, dom);
  }

  activationEpoch += 1;
  const fallbackBump = fallbackBumpForEpoch(activationEpoch);

  for (const plugin of activeEntries) {
    results.push(
      await activatePluginEntry(plugin, grants, options.sdkFactory, fallbackBump, dom, options.runtime),
    );
  }
  return results;
}

/**
 * Subscribe to server `plugin.lifecycle` SSE frames so enabling, disabling,
 * installing, uninstalling, or reordering plugins applies live across open tabs
 * without requiring a browser refresh.
 */
export function startPluginLifecycleSync(options: {
  readonly client: BootstrapClient;
  readonly sdkFactory: (pluginId: string, entry?: PluginBootstrapEntry) => ClientPluginSdk;
  readonly events: { readonly subscribe: (listener: (item: StreamItem) => void) => () => void };
  readonly safeMode?: boolean;
  readonly runtime?: ClientRuntime;
  readonly dom?: PluginDomPort;
}): () => void {
  const dom = options.dom ?? browserPluginDom;
  let queue: Promise<void> = Promise.resolve();
  let stopped = false;

  const unsubscribe = options.events.subscribe((item) => {
    if (stopped || item.stream !== 'plugin' || item.event.type !== 'plugin.lifecycle') return;
    const data = (item.event.data ?? {}) as {
      readonly action?: string;
      readonly pluginId?: string;
    };
    const action = data.action;
    const targetId = lifecycleTargetId(data, item.pluginId);
    const decision = lifecycleActionDecision(action);

    queue = queue
      .then(async () => {
        if (stopped) return;
        if (decision === 'dispose') {
          if (targetId) disposePluginClient(targetId, dom);
          return;
        }
        if (decision === 'bootstrap') {
          await bootstrapPlugins({
            client: options.client,
            sdkFactory: options.sdkFactory,
            dom,
            ...(options.safeMode !== undefined ? { safeMode: options.safeMode } : {}),
            ...(options.runtime !== undefined ? { runtime: options.runtime } : {}),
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
