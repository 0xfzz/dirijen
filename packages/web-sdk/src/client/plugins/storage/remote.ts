import type { StreamItem } from '../../../contracts/api.ts';
import { createBrowserStorage, type KeyValueStorage } from '../../runtime/storage.ts';
import { pluginStorageKey } from '../../runtime/storage-keys.ts';
import { createRemoteGrantLedger } from './grants.ts';
import { notifyPluginScopeListener } from './notifications.ts';
import { createRemoteReadAccess, type RemoteStorageState } from './remote-read.ts';
import { createRemoteSubscriptionAccess } from './remote-subscription.ts';
import { createRemoteWriteAccess } from './remote-write.ts';
import type { LegacyPluginClient, PluginPortSlices, PluginStorageAccess } from './support.ts';
import { resolveKvPort } from './support.ts';

export function createPluginStorageAccess(options: {
  readonly pluginId: string;
  readonly allowedRemote: () => boolean;
  readonly plugins?: PluginPortSlices | undefined;
  readonly client?: LegacyPluginClient | undefined;
  readonly events?: { readonly subscribe: (listener: (item: StreamItem) => void) => () => void };
  readonly localStorage?: KeyValueStorage;
  readonly onListenerError?: ((error: unknown) => void) | undefined;
  readonly registerDisposer: (fn: () => void) => void;
}): PluginStorageAccess {
  const local = options.localStorage ?? createBrowserStorage();
  const kvPort = resolveKvPort(options.plugins, options.client);
  const remoteCache: RemoteStorageState['remoteCache'] = new Map();
  const inflight: RemoteStorageState['inflight'] = new Map();
  const remoteWrites: RemoteStorageState['remoteWrites'] = new Map();
  const operationGenerations: RemoteStorageState['operationGenerations'] = new Map();
  // Keyed subscriptions are bespoke (no snapshot/version; keys created on demand
  // and evicted on last unsubscribe), so they stay a lazy per-composite Set.
  const listenersByKey = new Map<string, Set<() => void>>();

  const cacheKey = (scopeKey: string, key: string): string => `${scopeKey}\u0000${key}`;
  const localStorageKey = (key: string): string => pluginStorageKey(options.pluginId, key);
  const emitKey = (composite: string): void => {
    notifyPluginScopeListener(listenersByKey, composite, options.onListenerError);
  };
  const clearRemoteCache = (): void => {
    const changed = [...remoteCache.keys()];
    remoteCache.clear();
    for (const composite of changed) emitKey(composite);
  };
  const remoteGrants = createRemoteGrantLedger({
    portAvailable: () => kvPort !== undefined,
    allowedRemote: options.allowedRemote,
    invalidate: clearRemoteCache,
  });
  const state: RemoteStorageState = {
    pluginId: options.pluginId,
    kvPort,
    remoteGrants,
    remoteCache,
    inflight,
    remoteWrites,
    operationGenerations,
    cacheKey,
    emitKey,
  };
  const subscriptions = createRemoteSubscriptionAccess({
    state,
    listenersByKey,
    events: options.events,
    registerDisposer: options.registerDisposer,
  });
  const reads = createRemoteReadAccess({
    local,
    localStorageKey,
    state,
    ensureSse: subscriptions.ensureSse,
  });
  const writes = createRemoteWriteAccess({
    local,
    localStorageKey,
    state,
    ensureSse: subscriptions.ensureSse,
  });
  return { ...reads, ...writes, subscribe: subscriptions.subscribe };
}
