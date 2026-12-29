import type { PluginKvPort } from '../../api/plugins.ts';
import { type KeyValueStorage, removeStorageItem, writeJsonStorage } from '../../runtime/storage.ts';
import {
  isCurrentRemoteOperation,
  nextRemoteOperation,
  type RemoteCacheEntry,
  type RemoteStorageState,
} from './remote-read.ts';
import { type ClientPluginStorageScope, type PluginStorageAccess, resolveKvScopeKey } from './support.ts';

interface RemoteWriteAccessOptions {
  readonly local: KeyValueStorage;
  readonly localStorageKey: (key: string) => string;
  readonly state: RemoteStorageState;
  readonly ensureSse: () => void;
}

interface ReservedRemoteWrite {
  readonly previous: Promise<void> | undefined;
  readonly task: Promise<void>;
  readonly resolve: () => void;
  readonly reject: (error: unknown) => void;
}

interface RemoteMutation {
  readonly composite: string;
  readonly epoch: number;
  readonly generation: number;
  readonly previousCache: RemoteCacheEntry | undefined;
}

function reserveRemoteWrite(state: RemoteStorageState, composite: string): ReservedRemoteWrite {
  const previous = state.remoteWrites.get(composite);
  let resolve!: () => void;
  let reject!: (error: unknown) => void;
  const task = new Promise<void>((resolveTask, rejectTask) => {
    resolve = resolveTask;
    reject = rejectTask;
  });
  // Reserve the key before any synchronous getter, adapter work, or withheld
  // early return. Followers therefore observe this attempt immediately.
  state.remoteWrites.set(composite, task);
  return { previous, task, resolve, reject };
}

function rollbackFailedMutation(state: RemoteStorageState, mutation: RemoteMutation, error: unknown): never {
  if (state.remoteGrants.denyIfExplicit(error)) throw error;
  if (isCurrentRemoteOperation(state, mutation.composite, mutation.epoch, mutation.generation)) {
    if (mutation.previousCache === undefined) state.remoteCache.delete(mutation.composite);
    else state.remoteCache.set(mutation.composite, mutation.previousCache);
    state.emitKey(mutation.composite);
  }
  throw error;
}

async function executeRemoteMutation(
  state: RemoteStorageState,
  composite: string,
  optimistic: RemoteCacheEntry,
  operation: (port: PluginKvPort) => Promise<unknown>,
  previous: Promise<void> | undefined,
): Promise<void> {
  if (previous !== undefined) {
    // The predecessor's rejection remains on its caller-facing task. This
    // writer waits for ordering only, then verifies the current grant.
    await Promise.allSettled([previous]);
  }
  state.remoteGrants.assertWritable();
  // Preserve the capability-withheld no-op settlement without fabricating a
  // remotely loaded or durably persisted value.
  const port = state.kvPort;
  if (!state.remoteGrants.refresh() || port === undefined) return;

  const mutation: RemoteMutation = {
    composite,
    epoch: state.remoteGrants.epoch,
    generation: nextRemoteOperation(state, composite),
    previousCache: state.remoteCache.get(composite),
  };
  state.remoteCache.set(composite, optimistic);
  state.emitKey(composite);
  try {
    await operation(port);
  } catch (error) {
    rollbackFailedMutation(state, mutation, error);
  }
}

function mutateRemote(
  state: RemoteStorageState,
  composite: string,
  optimistic: RemoteCacheEntry,
  operation: (port: PluginKvPort) => Promise<unknown>,
): Promise<void> {
  const reserved = reserveRemoteWrite(state, composite);
  const run = async (): Promise<void> => {
    try {
      await executeRemoteMutation(state, composite, optimistic, operation, reserved.previous);
      reserved.resolve();
    } catch (error) {
      // The returned task is the sole caller-facing rejection channel.
      reserved.reject(error);
    } finally {
      if (state.remoteWrites.get(composite) === reserved.task) state.remoteWrites.delete(composite);
    }
  };
  void run();
  return reserved.task;
}

type RemoteWriteAccess = Pick<PluginStorageAccess, 'set' | 'delete'>;

export function createRemoteWriteAccess(options: RemoteWriteAccessOptions): RemoteWriteAccess {
  const { state } = options;

  async function set<T = unknown>(key: string, value: T, scope?: ClientPluginStorageScope): Promise<void> {
    const scopeKey = resolveKvScopeKey(scope);
    const composite = state.cacheKey(scopeKey, key);
    if (scopeKey === 'local') {
      writeJsonStorage(options.local, options.localStorageKey(key), value);
      state.emitKey(composite);
      return;
    }
    options.ensureSse();
    await mutateRemote(state, composite, { loaded: true, hasValue: true, value }, async (port) => {
      await port.kvSet(state.pluginId, { scope: scopeKey, key, value });
    });
  }

  async function deleteValue(key: string, scope?: ClientPluginStorageScope): Promise<void> {
    const scopeKey = resolveKvScopeKey(scope);
    const composite = state.cacheKey(scopeKey, key);
    if (scopeKey === 'local') {
      removeStorageItem(options.local, options.localStorageKey(key));
      state.emitKey(composite);
      return;
    }
    options.ensureSse();
    await mutateRemote(
      state,
      composite,
      { loaded: true, hasValue: false, value: undefined },
      async (port) => {
        await port.kvDelete(state.pluginId, { scope: scopeKey, key });
      },
    );
  }

  return { set, delete: deleteValue };
}
