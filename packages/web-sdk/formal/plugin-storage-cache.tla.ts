/**
 * DIRECT — exercises `packages/web-sdk/src/client/plugins/storage.ts`
 * (`createPluginStorageAccess`: `load`/`get`/`getSync`/`isLoaded`, the
 * `inflight` dedupe map, the `remoteCache` loaded/hasValue entries, error
 * non-caching, remote `set`/`delete` optimistic cache with rollback on wire
 * failure and `allowedRemote() === false` bypass, key subscriptions, `ensureSse`,
 * and the `plugin.kv.updated` SSE handler including its data validator/filter
 * guards).
 *
 * State: guarded scenario result fields (load deltas/result tags, cached-get
 * delta, failure retry deltas, missing-key loaded flags), key-notification
 * counts, SSE attachment count/listener count, linear SSE stage 0..4,
 * optimistic set/delete call deltas, and failed-set/failed-delete rollback
 * values/loaded/notify deltas.
 * Bounds: plugins `p1`/`p_local_only`, keys `k`/`fail`/`missing`/`sse`/
 * `optimistic`/`blocked`/`fail-set`/`fail-delete`; fixed fake
 * client/event/local-storage doubles; each scenario and SSE step runs once in
 * the fixed order wrong-plugin -> set -> delete -> malformed. `Date.now` is
 * unused.
 * No constraints or symmetry reductions.
 * Properties: `sseAttachedExactlyOnce`, `remoteSetDeleteOptimisticHolds`,
 * `remoteFailureRollbackRestoresCache`, `allowedRemoteFalseSkipsWireHolds`,
 * `concurrentLoadsDedupeInflight`, `cachedGetAvoidsRemoteFetch`,
 * `failedLoadsDedupeAndAreNotCached`, `absentRemoteKeyCachesLoadedMissingValue`,
 * `sseWrongPluginIsIgnoredProperty`, `sseSetUpdatesCacheAndNotifiesProperty`,
 * `sseDeleteClearsCacheAndNotifiesProperty`,
 * `sseMalformedPayloadIsIgnoredProperty`.
 * Search bound: one run takes part in at most two of the seven scenario groups
 * (load, fail, missing, set-delete, rollback, local-only, sse). The groups use
 * separate keys, so every ordered pair is checked; runs mixing three or more
 * are left out. Without this the search took over 40 minutes.
 * Exclusions: `local` scope writes/reads (in-memory `KeyValueStorage`),
 * typed Valibot schema/decoder reads, `PluginsApi` narrow-port wiring (covered by
 * `plugin-storage-hardening.test.ts`), legacy positional `call` fallback,
 * plugin-settings store / `hydratePluginSettings`, localStorage quota errors.
 */

import { createClientRuntime } from '../src/client/plugins/runtime.ts';
import { createPluginStorageAccess } from '../src/client/plugins/storage.ts';
import type { KeyValueStorage } from '../src/client/runtime/storage.ts';
import type { StreamItem } from '../src/contracts/api.ts';
import type { PluginKvScopeKey } from '../src/contracts/plugins.ts';

const tagOf = (value: unknown): string => {
  if (typeof value === 'string') return value;
  if (value === undefined) return 'undefined';
  return 'other';
};

let kvGetCalls = 0;
let kvSetCalls = 0;
let kvDeleteCalls = 0;
let disposerRegistrations = 0;
let keyNotifications = 0;
let optimisticNotifications = 0;
let rollbackNotifications = 0;
const eventListeners: Array<(item: StreamItem) => void> = [];

const local: KeyValueStorage = {
  getItem: () => null,
  setItem: () => {},
  removeItem: () => {},
};
const runtime = createClientRuntime({ storage: local });

const client = {
  async kvGet(
    _pluginId: string,
    input?: { readonly scope?: PluginKvScopeKey; readonly key?: string },
  ): Promise<{ readonly scope: PluginKvScopeKey; readonly key: string; readonly value?: string }> {
    kvGetCalls += 1;
    const scope: PluginKvScopeKey = input?.scope ?? 'global';
    const key = input?.key ?? '';
    if (key === 'fail') throw new Error('network');
    if (key === 'k') return { scope, key, value: 'remote-k' };
    return { scope, key };
  },
  async kvSet(
    _pluginId: string,
    input: { readonly scope?: PluginKvScopeKey; readonly key: string; readonly value: unknown },
  ): Promise<{ readonly scope: PluginKvScopeKey; readonly key: string; readonly value: unknown }> {
    kvSetCalls += 1;
    if (input.value === 'after') throw new Error('network');
    return {
      scope: input.scope ?? 'global',
      key: input.key,
      value: input.value,
    };
  },
  async kvDelete(
    _pluginId: string,
    input: { readonly scope?: PluginKvScopeKey; readonly key: string },
  ): Promise<{ readonly deleted: boolean }> {
    kvDeleteCalls += 1;
    if (input.key === 'fail-delete') throw new Error('network');
    return { deleted: true };
  },
};

const storage = createPluginStorageAccess({
  pluginId: 'p1',
  allowedRemote: () => true,
  client,
  localStorage: runtime.storage,
  registerDisposer: () => {
    disposerRegistrations += 1;
  },
  events: {
    subscribe: (listener) => {
      eventListeners.push(listener);
      return () => {};
    },
  },
});

storage.subscribe('sse', undefined, () => {
  keyNotifications += 1;
});
storage.subscribe('optimistic', undefined, () => {
  optimisticNotifications += 1;
});
storage.subscribe('fail-set', undefined, () => {
  rollbackNotifications += 1;
});
storage.subscribe('fail-delete', undefined, () => {
  rollbackNotifications += 1;
});

const streamItem = (pluginId: string, type: string, data: unknown): StreamItem => ({
  stream: 'plugin',
  seq: 1,
  at: 0,
  sessionId: null,
  pluginId,
  event: { type, data },
});

/** The first two scenario groups a run takes part in; see the bound in the header. */
type Group = 'load' | 'fail' | 'missing' | 'set-delete' | 'rollback' | 'local-only' | 'sse';
let groupA: Group | 'none' = 'none';
let groupB: Group | 'none' = 'none';

const joins = (group: Group): boolean => {
  if (groupA === group || groupB === group) return true;
  if (groupA === 'none') {
    groupA = group;
    return true;
  }
  if (groupB === 'none') {
    groupB = group;
    return true;
  }
  return false;
};

let concurrentRan = false;
let concurrentDelta = 0;
let concurrentResultTags: string[] = [];
let concurrentEqual = false;
let syncAfterConcurrent = 'unset';
let loadedAfterConcurrent = false;

export const loadConcurrently = async () => {
  if (concurrentRan) return;
  if (!joins('load')) return;
  concurrentRan = true;
  const before = kvGetCalls;
  const results: unknown[] = await Promise.all([storage.load('k'), storage.load('k')]);
  concurrentDelta = kvGetCalls - before;
  concurrentResultTags = results.map((value) => tagOf(value));
  concurrentEqual = results.length === 2 && results[0] === results[1];
  syncAfterConcurrent = tagOf(storage.getSync('k'));
  loadedAfterConcurrent = storage.isLoaded('k');
};

let cachedGetRan = false;
let cachedGetDelta = 0;
let cachedGetTag = 'unset';

export const getAfterConcurrentLoad = async () => {
  if (!concurrentRan || cachedGetRan) return;
  if (!joins('load')) return;
  cachedGetRan = true;
  const before = kvGetCalls;
  const value = await storage.get('k');
  cachedGetDelta = kvGetCalls - before;
  cachedGetTag = tagOf(value);
};

let failRan = false;
let failConcurrentDelta = 0;
let failConcurrentTags: string[] = [];
let failRetryDelta = 0;
let failSecondTag = 'unset';
let failLoadedMid = false;
let failLoadedAfter = false;

export const loadFailingConcurrentlyThenRetry = async () => {
  if (failRan) return;
  if (!joins('fail')) return;
  failRan = true;
  const before = kvGetCalls;
  const results: unknown[] = await Promise.all([storage.get('fail'), storage.get('fail')]);
  failConcurrentDelta = kvGetCalls - before;
  failConcurrentTags = results.map((value) => tagOf(value));
  failLoadedMid = storage.isLoaded('fail');
  const beforeRetry = kvGetCalls;
  const retry = await storage.get('fail');
  failRetryDelta = kvGetCalls - beforeRetry;
  failSecondTag = tagOf(retry);
  failLoadedAfter = storage.isLoaded('fail');
};

let missingRan = false;
let missingFirstDelta = 0;
let missingSecondDelta = 0;
let missingLoaded = false;
let missingFirstTag = 'unset';
let missingSecondTag = 'unset';
let missingSyncTag = 'unset';

export const loadAbsentRemoteKeyThenGet = async () => {
  if (missingRan) return;
  if (!joins('missing')) return;
  missingRan = true;
  const before = kvGetCalls;
  const first = await storage.get('missing');
  missingFirstDelta = kvGetCalls - before;
  missingLoaded = storage.isLoaded('missing');
  missingSyncTag = tagOf(storage.getSync('missing'));
  missingFirstTag = tagOf(first);
  const beforeSecond = kvGetCalls;
  const second = await storage.get('missing');
  missingSecondDelta = kvGetCalls - beforeSecond;
  missingSecondTag = tagOf(second);
};

let setDeleteRan = false;
let setCallDelta = 0;
let deleteCallDelta = 0;
let optimisticSetSync = 'unset';
let optimisticSetLoaded = false;
let optimisticDeleteSync = 'unset';
let optimisticDeleteLoaded = false;
let optimisticNotifyDelta = 0;

let localOnlyRan = false;
let localOnlyWireDelta = 0;
let localOnlySetSync = 'unset';
let localOnlyDeleteSync = 'unset';
let localOnlyLoaded = false;

let rollbackRan = false;
let rollbackSetThrew = false;
let rollbackSetSync = 'unset';
let rollbackSetLoaded = false;
let rollbackSetNotifyDelta = 0;
let rollbackDeleteThrew = false;
let rollbackDeleteSync = 'unset';
let rollbackDeleteLoaded = false;
let rollbackDeleteNotifyDelta = 0;

let sseStage: 0 | 1 | 2 | 3 | 4 = 0;
let wrongPluginSyncTag = 'unset';
let wrongPluginLoaded = false;
let wrongPluginNotifyDelta = 0;
let setSyncTag = 'unset';
let setLoaded = false;
let setNotifyDelta = 0;
let deleteSyncTag = 'unset';
let deleteLoaded = false;
let deleteNotifyDelta = 0;
let malformedSyncTag = 'unset';
let malformedLoaded = false;
let malformedNotifyDelta = 0;

const emitToStorage = (item: StreamItem): boolean => {
  const listener = eventListeners[0];
  if (listener === undefined) return false;
  listener(item);
  return true;
};

const localOnlyStorage = createPluginStorageAccess({
  pluginId: 'p_local_only',
  allowedRemote: () => false,
  client,
  localStorage: runtime.storage,
  registerDisposer: () => {},
});

export const remoteSetDeleteOptimistic = async () => {
  if (setDeleteRan) return;
  if (!joins('set-delete')) return;
  setDeleteRan = true;
  const beforeNotifies = optimisticNotifications;
  const beforeSet = kvSetCalls;
  await storage.set('optimistic', 'optimistic-val', 'global');
  setCallDelta = kvSetCalls - beforeSet;
  optimisticSetSync = tagOf(storage.getSync('optimistic', 'global'));
  optimisticSetLoaded = storage.isLoaded('optimistic', 'global');
  const beforeDelete = kvDeleteCalls;
  await storage.delete('optimistic', 'global');
  deleteCallDelta = kvDeleteCalls - beforeDelete;
  optimisticDeleteSync = tagOf(storage.getSync('optimistic', 'global'));
  optimisticDeleteLoaded = storage.isLoaded('optimistic', 'global');
  optimisticNotifyDelta = optimisticNotifications - beforeNotifies;
};

export const remoteFailureRollback = async () => {
  if (rollbackRan) return;
  if (!joins('rollback')) return;
  rollbackRan = true;
  await storage.set('fail-set', 'before', 'global');
  const beforeSet = rollbackNotifications;
  try {
    await storage.set('fail-set', 'after', 'global');
  } catch {
    rollbackSetThrew = true;
  }
  rollbackSetSync = tagOf(storage.getSync('fail-set', 'global'));
  rollbackSetLoaded = storage.isLoaded('fail-set', 'global');
  rollbackSetNotifyDelta = rollbackNotifications - beforeSet;

  await storage.set('fail-delete', 'seed', 'global');
  const beforeDelete = rollbackNotifications;
  try {
    await storage.delete('fail-delete', 'global');
  } catch {
    rollbackDeleteThrew = true;
  }
  rollbackDeleteSync = tagOf(storage.getSync('fail-delete', 'global'));
  rollbackDeleteLoaded = storage.isLoaded('fail-delete', 'global');
  rollbackDeleteNotifyDelta = rollbackNotifications - beforeDelete;
};

export const allowedRemoteFalseSkipsWire = async () => {
  if (localOnlyRan) return;
  if (!joins('local-only')) return;
  localOnlyRan = true;
  const beforeSet = kvSetCalls;
  const beforeDelete = kvDeleteCalls;
  await localOnlyStorage.set('blocked', 'blocked-val', 'global');
  localOnlySetSync = tagOf(localOnlyStorage.getSync('blocked', 'global'));
  localOnlyLoaded = localOnlyStorage.isLoaded('blocked', 'global');
  await localOnlyStorage.delete('blocked', 'global');
  localOnlyDeleteSync = tagOf(localOnlyStorage.getSync('blocked', 'global'));
  localOnlyWireDelta += kvSetCalls - beforeSet + (kvDeleteCalls - beforeDelete);
};

export const sseWrongPluginIsIgnored = () => {
  if (sseStage !== 0) return;
  if (!joins('sse')) return;
  const before = keyNotifications;
  const delivered = emitToStorage(
    streamItem('other', 'plugin.kv.updated', { scope: 'global', key: 'sse', value: 'bad' }),
  );
  if (!delivered) return;
  sseStage = 1;
  wrongPluginSyncTag = tagOf(storage.getSync('sse'));
  wrongPluginLoaded = storage.isLoaded('sse');
  wrongPluginNotifyDelta = keyNotifications - before;
};

export const sseSetUpdatesCacheAndNotifies = () => {
  if (sseStage !== 1) return;
  if (!joins('sse')) return;
  const before = keyNotifications;
  const delivered = emitToStorage(
    streamItem('p1', 'plugin.kv.updated', {
      scope: 'global',
      key: 'sse',
      value: 'from-sse',
    }),
  );
  if (!delivered) return;
  sseStage = 2;
  setSyncTag = tagOf(storage.getSync('sse'));
  setLoaded = storage.isLoaded('sse');
  setNotifyDelta = keyNotifications - before;
};

export const sseDeleteClearsCacheAndNotifies = () => {
  if (sseStage !== 2) return;
  if (!joins('sse')) return;
  const before = keyNotifications;
  const delivered = emitToStorage(
    streamItem('p1', 'plugin.kv.updated', { scope: 'global', key: 'sse', deleted: true }),
  );
  if (!delivered) return;
  sseStage = 3;
  deleteSyncTag = tagOf(storage.getSync('sse'));
  deleteLoaded = storage.isLoaded('sse');
  deleteNotifyDelta = keyNotifications - before;
};

export const sseMalformedPayloadIsIgnored = () => {
  if (sseStage !== 3) return;
  if (!joins('sse')) return;
  const before = keyNotifications;
  const delivered = emitToStorage(
    streamItem('p1', 'plugin.kv.updated', { key: 'sse', value: 'missing-scope' }),
  );
  if (!delivered) return;
  sseStage = 4;
  malformedSyncTag = tagOf(storage.getSync('sse'));
  malformedLoaded = storage.isLoaded('sse');
  malformedNotifyDelta = keyNotifications - before;
};

export const sseAttachedExactlyOnce = () => disposerRegistrations === 1 && eventListeners.length === 1;

export const remoteSetDeleteOptimisticHolds = () => {
  if (!setDeleteRan) return true;
  return (
    setCallDelta === 1 &&
    deleteCallDelta === 1 &&
    optimisticSetSync === 'optimistic-val' &&
    optimisticSetLoaded === true &&
    optimisticDeleteSync === 'undefined' &&
    optimisticDeleteLoaded === true &&
    optimisticNotifyDelta === 2
  );
};

export const remoteFailureRollbackRestoresCache = () => {
  if (!rollbackRan) return true;
  return (
    rollbackSetThrew &&
    rollbackSetSync === 'before' &&
    rollbackSetLoaded === true &&
    rollbackSetNotifyDelta === 2 &&
    rollbackDeleteThrew &&
    rollbackDeleteSync === 'seed' &&
    rollbackDeleteLoaded === true &&
    rollbackDeleteNotifyDelta === 2
  );
};

export const allowedRemoteFalseSkipsWireHolds = () => {
  if (!localOnlyRan) return true;
  return (
    localOnlyWireDelta === 0 &&
    localOnlySetSync === 'undefined' &&
    localOnlyLoaded === false &&
    localOnlyDeleteSync === 'undefined'
  );
};

export const concurrentLoadsDedupeInflight = () => {
  if (!concurrentRan) return true;
  return (
    concurrentDelta === 1 &&
    concurrentEqual &&
    concurrentResultTags.length === 2 &&
    concurrentResultTags.includes('remote-k') &&
    concurrentResultTags[0] === 'remote-k' &&
    concurrentResultTags[1] === 'remote-k' &&
    syncAfterConcurrent === 'remote-k' &&
    loadedAfterConcurrent
  );
};

export const cachedGetAvoidsRemoteFetch = () => {
  if (!cachedGetRan) return true;
  return cachedGetDelta === 0 && cachedGetTag === 'remote-k';
};

export const failedLoadsDedupeAndAreNotCached = () => {
  if (!failRan) return true;
  return (
    failConcurrentDelta === 1 &&
    failRetryDelta === 1 &&
    failConcurrentTags.length === 2 &&
    failConcurrentTags[0] === 'undefined' &&
    failConcurrentTags[1] === 'undefined' &&
    failSecondTag === 'undefined' &&
    failLoadedMid === false &&
    failLoadedAfter === false
  );
};

export const absentRemoteKeyCachesLoadedMissingValue = () => {
  if (!missingRan) return true;
  return (
    missingFirstDelta === 1 &&
    missingSecondDelta === 0 &&
    missingLoaded &&
    missingFirstTag === 'undefined' &&
    missingSecondTag === 'undefined' &&
    missingSyncTag === 'undefined'
  );
};

export const sseWrongPluginIsIgnoredProperty = () => {
  if (sseStage < 1) return true;
  return wrongPluginSyncTag === 'undefined' && wrongPluginLoaded === false && wrongPluginNotifyDelta === 0;
};

export const sseSetUpdatesCacheAndNotifiesProperty = () => {
  if (sseStage < 2) return true;
  return setSyncTag === 'from-sse' && setLoaded === true && setNotifyDelta === 1;
};

export const sseDeleteClearsCacheAndNotifiesProperty = () => {
  if (sseStage < 3) return true;
  return deleteSyncTag === 'undefined' && deleteLoaded === true && deleteNotifyDelta === 1;
};

export const sseMalformedPayloadIsIgnoredProperty = () => {
  if (sseStage < 4) return true;
  return malformedSyncTag === 'undefined' && malformedLoaded === true && malformedNotifyDelta === 0;
};
