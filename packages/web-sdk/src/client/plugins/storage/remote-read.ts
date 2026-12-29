import * as v from 'valibot';
import type { PluginKvScopeKey } from '../../../contracts/plugins.ts';
import { HttpError } from '../../../shared/http-error.ts';
import type { PluginKvPort } from '../../api/plugins.ts';
import { type KeyValueStorage, readJsonStorage } from '../../runtime/storage.ts';
import type { RemoteGrantLedger } from './grants.ts';
import {
  type ClientPluginStorageScope,
  isPlainRecord,
  kvScopeKeySchema,
  type PluginKvDecoder,
  type PluginKvReadSpec,
  type PluginKvSchema,
  type PluginStorageAccess,
  readThroughSpec,
  resolveKvScopeKey,
} from './support.ts';

export interface RemoteCacheEntry {
  readonly loaded: boolean;
  readonly hasValue: boolean;
  readonly value: unknown;
}

interface InflightRemoteRead {
  readonly epoch: number;
  readonly promise: Promise<unknown>;
}

/** Mutable per-key remote state shared by the read, write, and SSE paths. */
export interface RemoteStorageState {
  readonly pluginId: string;
  readonly kvPort: PluginKvPort | undefined;
  readonly remoteGrants: RemoteGrantLedger;
  readonly remoteCache: Map<string, RemoteCacheEntry>;
  readonly inflight: Map<string, InflightRemoteRead>;
  readonly remoteWrites: Map<string, Promise<void>>;
  readonly operationGenerations: Map<string, number>;
  readonly cacheKey: (scopeKey: string, key: string) => string;
  readonly emitKey: (composite: string) => void;
}

interface RemoteReadAccessOptions {
  readonly local: KeyValueStorage;
  readonly localStorageKey: (key: string) => string;
  readonly state: RemoteStorageState;
  readonly ensureSse: () => void;
}

interface RemoteReadRequest {
  readonly composite: string;
  readonly scopeKey: PluginKvScopeKey;
  readonly key: string;
  readonly epoch: number;
  readonly generation: number;
}

export function nextRemoteOperation(state: RemoteStorageState, composite: string): number {
  const generation = (state.operationGenerations.get(composite) ?? 0) + 1;
  state.operationGenerations.set(composite, generation);
  return generation;
}

export function isCurrentRemoteOperation(
  state: RemoteStorageState,
  composite: string,
  epoch: number,
  generation: number,
): boolean {
  return (
    state.remoteGrants.refresh() &&
    state.remoteGrants.epoch === epoch &&
    state.operationGenerations.get(composite) === generation
  );
}

export function commitRemoteEntry(
  state: RemoteStorageState,
  request: RemoteReadRequest,
  entry: RemoteCacheEntry,
): boolean {
  if (!isCurrentRemoteOperation(state, request.composite, request.epoch, request.generation)) return false;
  state.remoteCache.set(request.composite, entry);
  state.emitKey(request.composite);
  return true;
}

function isRemoteAdapterContractFailure(error: unknown): boolean {
  return error instanceof HttpError && error.status === 502 && error.code === 'ADAPTER_INVALID';
}

function unavailableRemoteRead(state: RemoteStorageState): undefined {
  if (state.remoteGrants.denialError !== undefined) throw state.remoteGrants.denialError;
  return undefined;
}

function validAdapterResponse(response: unknown): response is Record<string, unknown> {
  if (!isPlainRecord(response)) return false;
  if (response['scope'] !== undefined && !v.safeParse(kvScopeKeySchema, response['scope']).success) {
    return false;
  }
  return response['key'] === undefined || typeof response['key'] === 'string';
}

function adapterResponseValue(response: unknown, key: string): unknown {
  // Legacy adapters may omit identity metadata, but supplied fields still honor
  // the shared KV DTO contract instead of poisoning the remote cache.
  if (!validAdapterResponse(response)) {
    throw new HttpError(
      502,
      'ADAPTER_INVALID',
      `remote storage adapter returned an invalid response for '${key}'`,
    );
  }
  return response['value'];
}

function handleRemoteReadError(state: RemoteStorageState, error: unknown): undefined {
  if (state.remoteGrants.denyIfExplicit(error) || isRemoteAdapterContractFailure(error)) throw error;
  // A transient failure remains missing-but-not-loaded so the next read retries.
  return undefined;
}

function startRemoteRead(state: RemoteStorageState, request: RemoteReadRequest): Promise<unknown> {
  let marker: InflightRemoteRead | undefined;
  const promise = (async () => {
    try {
      if (state.kvPort === undefined) return undefined;
      const response = await state.kvPort.kvGet(state.pluginId, {
        scope: request.scopeKey,
        key: request.key,
      });
      const value = adapterResponseValue(response, request.key);
      commitRemoteEntry(state, request, { loaded: true, hasValue: value !== undefined, value });
      return value;
    } catch (error) {
      return handleRemoteReadError(state, error);
    } finally {
      // A stale request must never release a newer request for the same key.
      if (marker !== undefined && state.inflight.get(request.composite) === marker) {
        state.inflight.delete(request.composite);
      }
    }
  })();
  marker = { epoch: request.epoch, promise };
  state.inflight.set(request.composite, marker);
  return promise;
}

async function readRemoteRaw(
  options: RemoteReadAccessOptions,
  scopeKey: PluginKvScopeKey,
  key: string,
): Promise<unknown> {
  options.ensureSse();
  const { state } = options;
  const composite = state.cacheKey(scopeKey, key);
  if (!state.remoteGrants.refresh()) return unavailableRemoteRead(state);

  // A read cannot overtake a queued mutation: its response must describe the
  // same write ordering as the optimistic cache it may replace. Waiting for a
  // predecessor's settlement observes, but does not re-own, its rejection.
  for (;;) {
    const pendingWrite = state.remoteWrites.get(composite);
    if (pendingWrite === undefined) break;
    await Promise.allSettled([pendingWrite]);
    if (!state.remoteGrants.refresh()) return unavailableRemoteRead(state);
  }
  const existing = state.inflight.get(composite);
  if (existing?.epoch === state.remoteGrants.epoch) return await existing.promise;

  return await startRemoteRead(state, {
    composite,
    scopeKey,
    key,
    epoch: state.remoteGrants.epoch,
    generation: nextRemoteOperation(state, composite),
  });
}

function readLocalRaw(options: RemoteReadAccessOptions, key: string): unknown {
  const value = readJsonStorage(options.local, options.localStorageKey(key));
  return value === null ? undefined : value;
}

function readCachedRemoteRaw(state: RemoteStorageState, scopeKey: PluginKvScopeKey, key: string): unknown {
  if (!state.remoteGrants.refresh()) return undefined;
  const entry = state.remoteCache.get(state.cacheKey(scopeKey, key));
  return entry?.hasValue === true ? entry.value : undefined;
}

type RemoteReadAccess = Pick<PluginStorageAccess, 'getSync' | 'load' | 'get' | 'isLoaded'>;

export function createRemoteReadAccess(options: RemoteReadAccessOptions): RemoteReadAccess {
  const { state } = options;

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
    const raw = scopeKey === 'local' ? readLocalRaw(options, key) : readCachedRemoteRaw(state, scopeKey, key);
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
    const raw =
      scopeKey === 'local' ? readLocalRaw(options, key) : await readRemoteRaw(options, scopeKey, key);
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
      raw = readLocalRaw(options, key);
    } else {
      if (!state.remoteGrants.refresh()) return unavailableRemoteRead(state);
      const cached = state.remoteCache.get(state.cacheKey(scopeKey, key));
      raw =
        cached?.loaded === true
          ? cached.hasValue
            ? cached.value
            : undefined
          : await readRemoteRaw(options, scopeKey, key);
    }
    return readThroughSpec(raw, spec);
  }

  return {
    isLoaded(key, scope) {
      const scopeKey = resolveKvScopeKey(scope);
      if (scopeKey === 'local') return true;
      if (!state.remoteGrants.refresh()) return false;
      return state.remoteCache.get(state.cacheKey(scopeKey, key))?.loaded === true;
    },
    getSync,
    load,
    get,
  };
}
