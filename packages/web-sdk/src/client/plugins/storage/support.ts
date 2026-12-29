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
import type { StreamItem } from '../../../contracts/api.ts';
import type { PluginKvScopeKey } from '../../../contracts/plugins.ts';
import { createObservableStore, type ObservableStore } from '../../../shared/observable-store.ts';
import {
  createPluginsApiFromCall,
  type PluginKvPort,
  type PluginSettingsPort,
  type PluginsApi,
  pickPluginKvPort,
  pickPluginSettingsPort,
} from '../../api/plugins.ts';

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

export type PluginKvReadSpec = PluginKvSchema | PluginKvDecoder<unknown>;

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

export function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function normalizeObject(value: unknown): Record<string, unknown> {
  return isPlainRecord(value) ? value : {};
}

export function decodeKvValue(value: unknown, spec: PluginKvReadSpec): unknown {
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

export function readThroughSpec(value: unknown, spec?: PluginKvReadSpec): unknown {
  if (spec === undefined || value === undefined) return value;
  return decodeKvValue(value, spec);
}

export const kvScopeKeySchema = v.custom<PluginKvScopeKey>(
  (value) =>
    typeof value === 'string' &&
    (value === 'global' || value.startsWith('workspace:') || value.startsWith('session:')),
  'invalid plugin kv scope',
);

export const kvUpdatedEventDataSchema = v.object({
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

export type PluginPortSlices = Partial<Pick<PluginsApi, 'saveSettings' | 'kvGet' | 'kvSet' | 'kvDelete'>>;

export type LegacyPluginClient = {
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

export function resolveSettingsPort(
  plugins: PluginPortSlices | undefined,
  client: LegacyPluginClient | undefined,
): PluginSettingsPort | undefined {
  const direct = pickPluginSettingsPort(plugins) ?? pickPluginSettingsPort(client);
  if (direct !== undefined) return direct;
  const legacyCall = legacyCallOf(client);
  return legacyCall === undefined ? undefined : pickPluginSettingsPort(createPluginsApiFromCall(legacyCall));
}

export function resolveKvPort(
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
