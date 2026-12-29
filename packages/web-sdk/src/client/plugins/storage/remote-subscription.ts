import * as v from 'valibot';
import type { StreamItem } from '../../../contracts/api.ts';
import {
  commitRemoteEntry,
  nextRemoteOperation,
  type RemoteCacheEntry,
  type RemoteStorageState,
} from './remote-read.ts';
import {
  type ClientPluginStorageScope,
  kvUpdatedEventDataSchema,
  type PluginStorageAccess,
  resolveKvScopeKey,
} from './support.ts';

type PluginStorageEvents = { readonly subscribe: (listener: (item: StreamItem) => void) => () => void };

interface RemoteSubscriptionAccessOptions {
  readonly state: RemoteStorageState;
  readonly listenersByKey: Map<string, Set<() => void>>;
  readonly events: PluginStorageEvents | undefined;
  readonly registerDisposer: (fn: () => void) => void;
}

interface RemoteSubscriptionAccess {
  readonly ensureSse: () => void;
  readonly subscribe: PluginStorageAccess['subscribe'];
}

function eventCacheEntry(data: v.InferOutput<typeof kvUpdatedEventDataSchema>): RemoteCacheEntry {
  if (data.deleted === true) return { loaded: true, hasValue: false, value: undefined };
  return { loaded: true, hasValue: data.value !== undefined, value: data.value };
}

function handleRemoteEvent(state: RemoteStorageState, item: StreamItem): void {
  if (
    item.stream !== 'plugin' ||
    item.pluginId !== state.pluginId ||
    item.event.type !== 'plugin.kv.updated'
  ) {
    return;
  }
  const parsedData = v.safeParse(kvUpdatedEventDataSchema, item.event.data);
  if (!parsedData.success) return;
  const data = parsedData.output;
  if (data.key === undefined || data.key === '' || data.scope === undefined) return;
  if (!state.remoteGrants.refresh()) return;

  const composite = state.cacheKey(data.scope, data.key);
  commitRemoteEntry(
    state,
    {
      composite,
      scopeKey: data.scope,
      key: data.key,
      epoch: state.remoteGrants.epoch,
      generation: nextRemoteOperation(state, composite),
    },
    eventCacheEntry(data),
  );
}

export function createRemoteSubscriptionAccess(
  options: RemoteSubscriptionAccessOptions,
): RemoteSubscriptionAccess {
  const { state } = options;
  let sseAttached = false;

  const ensureSse = (): void => {
    if (sseAttached || options.events === undefined) return;
    sseAttached = true;
    const unsubscribe = options.events.subscribe((item) => handleRemoteEvent(state, item));
    options.registerDisposer(unsubscribe);
  };

  function subscribe(
    key: string,
    scope: ClientPluginStorageScope | undefined,
    listener: () => void,
  ): () => void {
    const scopeKey = resolveKvScopeKey(scope);
    if (scopeKey !== 'local') ensureSse();
    const composite = state.cacheKey(scopeKey, key);
    let listeners = options.listenersByKey.get(composite);
    if (listeners === undefined) {
      listeners = new Set();
      options.listenersByKey.set(composite, listeners);
    }
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
      if (listeners.size === 0) options.listenersByKey.delete(composite);
    };
  }

  return { ensureSse, subscribe };
}
