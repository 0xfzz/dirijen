/**
 * Isomorphic reactive plugin persistence (`sdk.settings` + `sdk.storage`).
 *
 * - `sdk.settings` hydrates from `/api/plugins/bootstrap` and tracks live
 *   `plugin.settingsUpdated` SSE frames without manual fetches.
 * - `sdk.storage` persists scoped KV JSON seamlessly across `'local'`
 *   (browser `KeyValueStorage`) and server-synced `'global' | workspace | session`
 *   (`/api/plugins/:id/kv` + `plugin.kv.updated` SSE sync), allowing pure UI
 *   plugins to store durable structured state without writing `server.ts`.
 *
 * Persisted/localStorage/SSE payloads are untrusted JSON. Untyped reads return
 * `unknown`; typed reads always require a Valibot schema or decoder.
 */

import * as v from 'valibot';
import type { StreamItem } from '../../contracts/api.ts';
import type { PluginKvScopeKey } from '../../contracts/plugins.ts';
import type { WireClient } from '../api/index.ts';
import {
  createBrowserStorage,
  type KeyValueStorage,
  readJsonStorage,
  removeStorageItem,
  writeJsonStorage,
} from '../runtime/storage.ts';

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

interface SettingsRecord {
  value: Record<string, unknown>;
  version: number;
  readonly listeners: Set<() => void>;
}

const settingsStoreMap = new Map<string, SettingsRecord>();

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

function ensureSettingsRecord(pluginId: string): SettingsRecord {
  let rec = settingsStoreMap.get(pluginId);
  if (rec === undefined) {
    rec = { value: {}, version: 0, listeners: new Set() };
    settingsStoreMap.set(pluginId, rec);
  }
  return rec;
}

export function hydratePluginSettings(pluginId: string, settings: unknown): void {
  const rec = ensureSettingsRecord(pluginId);
  rec.value = normalizeObject(settings);
  rec.version += 1;
  for (const listener of rec.listeners) listener();
}

export function resolveKvScopeKey(scope: ClientPluginStorageScope | undefined): PluginKvScopeKey | 'local' {
  if (scope === undefined || scope === 'global') return 'global';
  if (typeof scope === 'string') return scope;
  if ('workspaceId' in scope) return `workspace:${scope.workspaceId}`;
  return `session:${scope.sessionId}`;
}

export function createPluginSettingsAccess(options: {
  readonly pluginId: string;
  readonly client?: Pick<WireClient, 'call'> & Partial<Pick<WireClient, 'saveSettings'>>;
  readonly events?: { readonly subscribe: (listener: (item: StreamItem) => void) => () => void };
  readonly registerDisposer: (fn: () => void) => void;
}): PluginSettingsAccess {
  const rec = ensureSettingsRecord(options.pluginId);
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
        hydratePluginSettings(options.pluginId, item.event.data);
      }
    });
    options.registerDisposer(unsub);
  };

  function get(): Record<string, unknown>;
  function get<TSchema extends PluginKvSchema>(schema: TSchema): v.InferOutput<TSchema> | undefined;
  function get<T>(decode: PluginKvDecoder<T>): T | undefined;
  function get(spec?: PluginKvReadSpec): unknown {
    ensureSse();
    return spec === undefined ? rec.value : decodeKvValue(rec.value, spec);
  }

  return {
    get,
    async update(settings: Record<string, unknown>): Promise<void> {
      ensureSse();
      const next = { ...rec.value, ...settings };
      if (options.client?.saveSettings) {
        await options.client.saveSettings(options.pluginId, next);
      } else if (options.client?.call) {
        await options.client.call('PATCH', `/api/plugins/${encodeURIComponent(options.pluginId)}/settings`, {
          settings: next,
        });
      }
      hydratePluginSettings(options.pluginId, next);
    },
    subscribe(listener) {
      ensureSse();
      rec.listeners.add(listener);
      return () => {
        rec.listeners.delete(listener);
      };
    },
    getSnapshot() {
      return rec.version;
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
  readonly client?: Pick<WireClient, 'call'> & Partial<Pick<WireClient, 'kvGet' | 'kvSet' | 'kvDelete'>>;
  readonly events?: { readonly subscribe: (listener: (item: StreamItem) => void) => () => void };
  readonly localStorage?: KeyValueStorage;
  readonly registerDisposer: (fn: () => void) => void;
}): PluginStorageAccess {
  const local = options.localStorage ?? createBrowserStorage();
  const remoteCache = new Map<string, CacheEntry>();
  const inflight = new Map<string, Promise<unknown>>();
  const listenersByKey = new Map<string, Set<() => void>>();

  const cacheKey = (scopeKey: string, key: string): string => `${scopeKey}\u0000${key}`;
  const localStorageKey = (key: string): string => `dirijen:plugin:${options.pluginId}:kv:${key}`;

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
    if (!options.allowedRemote() || options.client === undefined) {
      remoteCache.set(comp, { loaded: true, hasValue: false, value: undefined });
      return undefined;
    }
    const existing = inflight.get(comp);
    if (existing !== undefined) return await existing;

    const req = (async () => {
      try {
        const res = options.client?.kvGet
          ? await options.client.kvGet(options.pluginId, { scope: scopeKey, key })
          : typeof options.client?.call === 'function'
            ? await options.client.call(
                'GET',
                `/api/plugins/${encodeURIComponent(options.pluginId)}/kv?scope=${encodeURIComponent(scopeKey)}&key=${encodeURIComponent(key)}`,
              )
            : undefined;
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
      remoteCache.set(comp, { loaded: true, hasValue: true, value });
      emitKey(comp);
      if (!options.allowedRemote() || options.client === undefined) return;
      if (options.client.kvSet) {
        await options.client.kvSet(options.pluginId, { scope: scopeKey, key, value });
      } else if (typeof options.client.call === 'function') {
        await options.client.call('PUT', `/api/plugins/${encodeURIComponent(options.pluginId)}/kv`, {
          scope: scopeKey,
          key,
          value,
        });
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
      remoteCache.set(comp, { loaded: true, hasValue: false, value: undefined });
      emitKey(comp);
      if (!options.allowedRemote() || options.client === undefined) return;
      if (options.client.kvDelete) {
        await options.client.kvDelete(options.pluginId, { scope: scopeKey, key });
      } else if (typeof options.client.call === 'function') {
        await options.client.call(
          'DELETE',
          `/api/plugins/${encodeURIComponent(options.pluginId)}/kv?scope=${encodeURIComponent(scopeKey)}&key=${encodeURIComponent(key)}`,
        );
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
