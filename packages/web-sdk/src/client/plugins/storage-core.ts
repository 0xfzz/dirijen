/**
 * Isomorphic reactive plugin persistence (`sdk.settings` + `sdk.storage`).
 *
 * - `sdk.settings` hydrates from the plugin bootstrap snapshot and tracks live
 *   `plugin.settingsUpdated` SSE frames without manual fetches.
 * - `sdk.storage` persists scoped KV JSON seamlessly across `'local'`
 *   (browser `KeyValueStorage`) and server-synced `'global' | workspace | session`
 *   (narrow `PluginsApi` KV ports + `plugin.kv.updated` SSE sync), allowing pure
 *   UI plugins to store durable structured state without writing `server.ts`.
 *
 * Persisted/localStorage/SSE payloads are untrusted JSON. Untyped reads return
 * `unknown`; typed reads always require a Valibot schema or decoder.
 */

import * as v from 'valibot';
import type { StreamItem } from '../../contracts/api.ts';
import type { PluginKvScopeKey } from '../../contracts/plugins.ts';
import { createObservableStore, type ObservableStore } from '../../shared/observable-store.ts';
import {
  createPluginsApiFromCall,
  type PluginKvPort,
  type PluginSettingsPort,
  type PluginsApi,
  pickPluginKvPort,
  pickPluginSettingsPort,
} from '../api/plugins.ts';
import {
  createBrowserStorage,
  type KeyValueStorage,
  readJsonStorage,
  removeStorageItem,
  writeJsonStorage,
} from '../runtime/storage.ts';
import { pluginStorageKey } from '../runtime/storage-keys.ts';

export type ClientPluginStorageScope =
  | 'local'
  | 'global'
  | `workspace:${string}`
  | `session:${string}`
  | { readonly workspaceId: string }
  | { readonly sessionId: string };

/** Valibot schema accepted by typed plugin KV/settings reads. */
export type PluginKvSchema = v.BaseSchema<unknown, unknown, v.BaseIssue<unknown>>;

/** Custom decoder accepted by typed plugin KV/settings reads; `undefined` means invalid/missing. */
export type PluginKvDecoder<T> = (value: unknown) => T | undefined;

type PluginKvReadSpec = PluginKvSchema | PluginKvDecoder<unknown>;

export interface PluginSettingsAccess {
  get(): Record<string, unknown>;
  get<TSchema extends PluginKvSchema>(schema: TSchema): v.InferOutput<TSchema> | undefined;
  get<T>(decode: PluginKvDecoder<T>): T | undefined;
  update(settings: Record<string, unknown>): Promise<void>;
  subscribe(listener: () => void): () => void;
  getSnapshot(): number;
}

export interface PluginStorageAccess {
  get(key: string, scope?: ClientPluginStorageScope): Promise<unknown>;
  get<TSchema extends PluginKvSchema>(
    key: string,
    scope: ClientPluginStorageScope | undefined,
    schema: TSchema,
  ): Promise<v.InferOutput<TSchema> | undefined>;
  get<T>(
    key: string,
    scope: ClientPluginStorageScope | undefined,
    decode: PluginKvDecoder<T>,
  ): Promise<T | undefined>;
  getSync(key: string, scope?: ClientPluginStorageScope): unknown;
  getSync<TSchema extends PluginKvSchema>(
    key: string,
    scope: ClientPluginStorageScope | undefined,
    schema: TSchema,
  ): v.InferOutput<TSchema> | undefined;
  getSync<T>(
    key: string,
    scope: ClientPluginStorageScope | undefined,
    decode: PluginKvDecoder<T>,
  ): T | undefined;
  load(key: string, scope?: ClientPluginStorageScope): Promise<unknown>;
  load<TSchema extends PluginKvSchema>(
    key: string,
    scope: ClientPluginStorageScope | undefined,
    schema: TSchema,
  ): Promise<v.InferOutput<TSchema> | undefined>;
  load<T>(
    key: string,
    scope: ClientPluginStorageScope | undefined,
    decode: PluginKvDecoder<T>,
  ): Promise<T | undefined>;
  isLoaded(key: string, scope?: ClientPluginStorageScope): boolean;
  set<T = unknown>(key: string, value: T, scope?: ClientPluginStorageScope): Promise<void>;
  delete(key: string, scope?: ClientPluginStorageScope): Promise<void>;
  subscribe(key: string, scope: ClientPluginStorageScope | undefined, listener: () => void): () => void;
}

type SettingsRecord = ObservableStore<Record<string, unknown>>;

export interface PluginSettingsStore {
  hydrate(pluginId: string, settings: unknown): void;
  getValue(pluginId: string): Record<string, unknown>;
  getRecord(pluginId: string): { readonly value: Record<string, unknown>; readonly version: number };
  getSnapshot(pluginId: string): number;
  subscribe(pluginId: string, listener: () => void): () => void;
  createAccess(
    options: Omit<Parameters<typeof createPluginSettingsAccessWithStore>[0], 'settings'>,
  ): PluginSettingsAccess;
  dispose(): void;
}

export function createPluginSettingsStore(): PluginSettingsStore {
  const records = new Map<string, SettingsRecord>();
  const ensureRecord = (pluginId: string): SettingsRecord => {
    let rec = records.get(pluginId);
    if (rec === undefined) {
      // Hydration always advances the observable version, even with an equal ref.
      rec = createObservableStore<Record<string, unknown>>({}, { equals: () => false, dedupe: true });
      records.set(pluginId, rec);
    }
    return rec;
  };
  const store: PluginSettingsStore = {
    hydrate(pluginId, settings) {
      ensureRecord(pluginId).set(normalizeObject(settings));
    },
    getValue: (pluginId) => ensureRecord(pluginId).getSnapshot(),
    getRecord: (pluginId) => {
      const rec = ensureRecord(pluginId);
      return { value: rec.getSnapshot(), version: rec.getVersion() };
    },
    getSnapshot: (pluginId) => ensureRecord(pluginId).getVersion(),
    subscribe(pluginId, listener) {
      return ensureRecord(pluginId).subscribe(listener);
    },
    createAccess(options) {
      return createPluginSettingsAccessWithStore({ ...options, settings: store });
    },
    dispose() {
      for (const rec of records.values()) rec.dispose();
      records.clear();
    },
  };
  return store;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function normalizeObject(value: unknown): Record<string, unknown> {
  return isPlainRecord(value) ? value : {};
}

function decodeKvValue(value: unknown, spec: PluginKvReadSpec): unknown {
  if (typeof spec === 'function') {
    try {
      return spec(value);
    } catch {
      return undefined;
    }
  }
  const parsed = v.safeParse(spec, value);
  return parsed.success ? parsed.output : undefined;
}

function readThroughSpec(value: unknown, spec?: PluginKvReadSpec): unknown {
  if (spec === undefined || value === undefined) return value;
  return decodeKvValue(value, spec);
}

const kvScopeKeySchema = v.custom<PluginKvScopeKey>(
  (value) =>
    typeof value === 'string' &&
    (value === 'global' || value.startsWith('workspace:') || value.startsWith('session:')),
  'invalid plugin kv scope',
);

const kvUpdatedEventDataSchema = v.object({
  scope: v.optional(kvScopeKeySchema),
  key: v.optional(v.string()),
  value: v.optional(v.unknown()),
  deleted: v.optional(v.boolean()),
});

export function resolveKvScopeKey(scope: ClientPluginStorageScope | undefined): PluginKvScopeKey | 'local' {
  if (scope === undefined || scope === 'global') return 'global';
  if (typeof scope === 'string') return scope;
  if ('workspaceId' in scope) return `workspace:${scope.workspaceId}`;
  return `session:${scope.sessionId}`;
}

type PluginPortSlices = Partial<Pick<PluginsApi, 'saveSettings' | 'kvGet' | 'kvSet' | 'kvDelete'>>;

type LegacyPluginClient = {
  readonly call?: unknown;
  readonly saveSettings?: unknown;
  readonly kvGet?: unknown;
  readonly kvSet?: unknown;
  readonly kvDelete?: unknown;
};

function legacyCallOf(client: unknown): unknown {
  if (typeof client !== 'object' || client === null) return undefined;
  const call = Reflect.get(client, 'call');
  return typeof call === 'function' ? call : undefined;
}

function resolveSettingsPort(
  plugins: PluginPortSlices | undefined,
  client: LegacyPluginClient | undefined,
): PluginSettingsPort | undefined {
  const direct = pickPluginSettingsPort(plugins) ?? pickPluginSettingsPort(client);
  if (direct !== undefined) return direct;
  const legacyCall = legacyCallOf(client);
  return legacyCall === undefined ? undefined : pickPluginSettingsPort(createPluginsApiFromCall(legacyCall));
}

function resolveKvPort(
  plugins: PluginPortSlices | undefined,
  client: LegacyPluginClient | undefined,
): PluginKvPort | undefined {
  const direct = pickPluginKvPort(plugins) ?? pickPluginKvPort(client);
  if (direct !== undefined) return direct;
  const legacyCall = legacyCallOf(client);
  return legacyCall === undefined ? undefined : pickPluginKvPort(createPluginsApiFromCall(legacyCall));
}

export function createPluginSettingsAccessWithStore(options: {
  readonly pluginId: string;
  readonly plugins?: PluginPortSlices | undefined;
  readonly client?: LegacyPluginClient | undefined;
  readonly events?: { readonly subscribe: (listener: (item: StreamItem) => void) => () => void };
  readonly registerDisposer: (fn: () => void) => void;
  readonly settings: PluginSettingsStore;
}): PluginSettingsAccess {
  const settings = options.settings;
  const settingsPort = resolveSettingsPort(options.plugins, options.client);
  let sseAttached = false;

  const ensureSse = (): void => {
    if (sseAttached || options.events === undefined) return;
    sseAttached = true;
    const unsub = options.events.subscribe((item) => {
      if (
        item.stream === 'plugin' &&
        item.pluginId === options.pluginId &&
        item.event.type === 'plugin.settingsUpdated'
      ) {
        settings.hydrate(options.pluginId, item.event.data);
      }
    });
    options.registerDisposer(unsub);
  };

  function get(): Record<string, unknown>;
  function get<TSchema extends PluginKvSchema>(schema: TSchema): v.InferOutput<TSchema> | undefined;
  function get<T>(decode: PluginKvDecoder<T>): T | undefined;
  function get(spec?: PluginKvReadSpec): unknown {
    ensureSse();
    const value = settings.getValue(options.pluginId);
    return spec === undefined ? value : decodeKvValue(value, spec);
  }

  return {
    get,
    async update(settingsUpdate: Record<string, unknown>): Promise<void> {
      ensureSse();
      const next = { ...settings.getValue(options.pluginId), ...settingsUpdate };
      if (settingsPort !== undefined) {
        await settingsPort.saveSettings(options.pluginId, next);
      }
      settings.hydrate(options.pluginId, next);
    },
    subscribe(listener) {
      ensureSse();
      return settings.subscribe(options.pluginId, listener);
    },
    getSnapshot() {
      return settings.getSnapshot(options.pluginId);
    },
  };
}

interface CacheEntry {
  loaded: boolean;
  hasValue: boolean;
  value: unknown;
}

export function createPluginStorageAccess(options: {
  readonly pluginId: string;
  readonly allowedRemote: () => boolean;
  readonly plugins?: PluginPortSlices | undefined;
  readonly client?: LegacyPluginClient | undefined;
  readonly events?: { readonly subscribe: (listener: (item: StreamItem) => void) => () => void };
  readonly localStorage?: KeyValueStorage;
  readonly registerDisposer: (fn: () => void) => void;
}): PluginStorageAccess {
  const local = options.localStorage ?? createBrowserStorage();
  const kvPort = resolveKvPort(options.plugins, options.client);
  const remoteCache = new Map<string, CacheEntry>();
  const inflight = new Map<string, Promise<unknown>>();
  // Keyed subscriptions are bespoke (no snapshot/version; keys created on demand
  // and evicted on last unsubscribe), so they stay a lazy per-composite Set.
  const listenersByKey = new Map<string, Set<() => void>>();

  const cacheKey = (scopeKey: string, key: string): string => `${scopeKey}\u0000${key}`;
  const localStorageKey = (key: string): string => pluginStorageKey(options.pluginId, key);

  const emitKey = (composite: string): void => {
    const set = listenersByKey.get(composite);
    if (!set) return;
    for (const listener of set) listener();
  };

  let sseAttached = false;
  const ensureSse = (): void => {
    if (sseAttached || options.events === undefined) return;
    sseAttached = true;
    const unsub = options.events.subscribe((item) => {
      if (
        item.stream !== 'plugin' ||
        item.pluginId !== options.pluginId ||
        item.event.type !== 'plugin.kv.updated'
      ) {
        return;
      }
      const parsedData = v.safeParse(kvUpdatedEventDataSchema, item.event.data);
      if (!parsedData.success) return;
      const data = parsedData.output;
      if (data.key === undefined || data.key === '' || data.scope === undefined) return;
      const comp = cacheKey(data.scope, data.key);
      if (data.deleted === true) {
        remoteCache.set(comp, { loaded: true, hasValue: false, value: undefined });
      } else {
        remoteCache.set(comp, {
          loaded: true,
          hasValue: data.value !== undefined,
          value: data.value,
        });
      }
      emitKey(comp);
    });
    options.registerDisposer(unsub);
  };

  const readLocalRaw = (key: string): unknown => {
    const val = readJsonStorage(local, localStorageKey(key));
    return val === null ? undefined : val;
  };

  const readRemoteRaw = async (scopeKey: PluginKvScopeKey, key: string): Promise<unknown> => {
    ensureSse();
    const comp = cacheKey(scopeKey, key);
    if (!options.allowedRemote() || kvPort === undefined) {
      remoteCache.set(comp, { loaded: true, hasValue: false, value: undefined });
      return undefined;
    }
    const existing = inflight.get(comp);
    if (existing !== undefined) return await existing;

    const req = (async () => {
      try {
        const res = await kvPort.kvGet(options.pluginId, { scope: scopeKey, key });
        const val = isPlainRecord(res) ? res['value'] : undefined;
        remoteCache.set(comp, { loaded: true, hasValue: val !== undefined, value: val });
        emitKey(comp);
        return val;
      } catch {
        // Do not cache transient network failures as missing keys.
        return undefined;
      } finally {
        inflight.delete(comp);
      }
    })();

    inflight.set(comp, req);
    return req;
  };

  function getSync(key: string, scope?: ClientPluginStorageScope): unknown;
  function getSync<TSchema extends PluginKvSchema>(
    key: string,
    scope: ClientPluginStorageScope | undefined,
    schema: TSchema,
  ): v.InferOutput<TSchema> | undefined;
  function getSync<T>(
    key: string,
    scope: ClientPluginStorageScope | undefined,
    decode: PluginKvDecoder<T>,
  ): T | undefined;
  function getSync(key: string, scope?: ClientPluginStorageScope, spec?: PluginKvReadSpec): unknown {
    const scopeKey = resolveKvScopeKey(scope);
    const raw =
      scopeKey === 'local'
        ? readLocalRaw(key)
        : (() => {
            const entry = remoteCache.get(cacheKey(scopeKey, key));
            return entry?.hasValue === true ? entry.value : undefined;
          })();
    return readThroughSpec(raw, spec);
  }

  function load(key: string, scope?: ClientPluginStorageScope): Promise<unknown>;
  function load<TSchema extends PluginKvSchema>(
    key: string,
    scope: ClientPluginStorageScope | undefined,
    schema: TSchema,
  ): Promise<v.InferOutput<TSchema> | undefined>;
  function load<T>(
    key: string,
    scope: ClientPluginStorageScope | undefined,
    decode: PluginKvDecoder<T>,
  ): Promise<T | undefined>;
  async function load(
    key: string,
    scope?: ClientPluginStorageScope,
    spec?: PluginKvReadSpec,
  ): Promise<unknown> {
    const scopeKey = resolveKvScopeKey(scope);
    const raw = scopeKey === 'local' ? readLocalRaw(key) : await readRemoteRaw(scopeKey, key);
    return readThroughSpec(raw, spec);
  }

  function get(key: string, scope?: ClientPluginStorageScope): Promise<unknown>;
  function get<TSchema extends PluginKvSchema>(
    key: string,
    scope: ClientPluginStorageScope | undefined,
    schema: TSchema,
  ): Promise<v.InferOutput<TSchema> | undefined>;
  function get<T>(
    key: string,
    scope: ClientPluginStorageScope | undefined,
    decode: PluginKvDecoder<T>,
  ): Promise<T | undefined>;
  async function get(
    key: string,
    scope?: ClientPluginStorageScope,
    spec?: PluginKvReadSpec,
  ): Promise<unknown> {
    const scopeKey = resolveKvScopeKey(scope);
    let raw: unknown;
    if (scopeKey === 'local') {
      raw = readLocalRaw(key);
    } else {
      const cached = remoteCache.get(cacheKey(scopeKey, key));
      raw =
        cached?.loaded === true
          ? cached.hasValue
            ? cached.value
            : undefined
          : await readRemoteRaw(scopeKey, key);
    }
    return readThroughSpec(raw, spec);
  }

  return {
    isLoaded(key, scope) {
      const scopeKey = resolveKvScopeKey(scope);
      if (scopeKey === 'local') return true;
      return remoteCache.get(cacheKey(scopeKey, key))?.loaded === true;
    },
    getSync,
    load,
    get,
    async set<T = unknown>(key: string, value: T, scope?: ClientPluginStorageScope): Promise<void> {
      const scopeKey = resolveKvScopeKey(scope);
      const comp = cacheKey(scopeKey, key);
      if (scopeKey === 'local') {
        writeJsonStorage(local, localStorageKey(key), value);
        emitKey(comp);
        return;
      }
      ensureSse();
      const previous = remoteCache.get(comp);
      remoteCache.set(comp, { loaded: true, hasValue: true, value });
      emitKey(comp);
      if (!options.allowedRemote() || kvPort === undefined) return;
      try {
        await kvPort.kvSet(options.pluginId, { scope: scopeKey, key, value });
      } catch (error) {
        if (previous === undefined) remoteCache.delete(comp);
        else remoteCache.set(comp, previous);
        emitKey(comp);
        throw error;
      }
    },
    async delete(key: string, scope?: ClientPluginStorageScope): Promise<void> {
      const scopeKey = resolveKvScopeKey(scope);
      const comp = cacheKey(scopeKey, key);
      if (scopeKey === 'local') {
        removeStorageItem(local, localStorageKey(key));
        emitKey(comp);
        return;
      }
      ensureSse();
      const previous = remoteCache.get(comp);
      remoteCache.set(comp, { loaded: true, hasValue: false, value: undefined });
      emitKey(comp);
      if (!options.allowedRemote() || kvPort === undefined) return;
      try {
        await kvPort.kvDelete(options.pluginId, { scope: scopeKey, key });
      } catch (error) {
        if (previous === undefined) remoteCache.delete(comp);
        else remoteCache.set(comp, previous);
        emitKey(comp);
        throw error;
      }
    },
    subscribe(key, scope, listener) {
      const scopeKey = resolveKvScopeKey(scope);
      if (scopeKey !== 'local') ensureSse();
      const comp = cacheKey(scopeKey, key);
      let set = listenersByKey.get(comp);
      if (set === undefined) {
        set = new Set();
        listenersByKey.set(comp, set);
      }
      set.add(listener);
      return () => {
        set.delete(listener);
        if (set.size === 0) listenersByKey.delete(comp);
      };
    },
  };
}
