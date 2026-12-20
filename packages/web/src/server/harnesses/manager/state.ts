/**
 * Harness-manager state: tracked entries, snapshots, discovery refresh, and
 * adapter hot-swap/unload lifecycle.
 */
import type { FileSystem } from '@dirijen/platform/fs';
import type { Dirijen } from '@dirijen/protocol';
import { CONTRACT_VERSION, errorMessage } from '@dirijen/protocol';
import type { DecoratedAdapterInfo, ManagedAdapterSnapshot } from '@dirijen/web-sdk';
import { formatIdentifierLabel } from '@dirijen/web-sdk';
import { HttpError } from '@dirijen/web-sdk/server';
import { Cause, Effect, Exit, type Layer, Option } from 'effect';
import { computeIconUrls } from '../assets.ts';
import { type DiscoveredHarness, discoverHarnesses } from '../discovery.ts';
import {
  formatHarnessActivationFailure,
  formatHarnessDiscoveryFailure,
  HarnessExportMissingError,
  HarnessRegisterError,
} from '../errors.ts';
import { loadHarnessEffect } from '../loader.ts';
import { AdapterRegistryService, type HarnessControlServices } from '../services.ts';
import type { HarnessLifecycleStore, HarnessStateRecord } from '../store.ts';
import type { AdapterHarnessManagerOptions } from './contracts.ts';
import { defaultRecord, type HarnessEntry, managedStatusOf } from './shared.ts';

export type ManagerLog = (
  level: 'info' | 'warn' | 'error',
  message: string,
  data?: Record<string, unknown>,
) => void;

export interface ManagerStateInput {
  readonly options: AdapterHarnessManagerOptions;
  readonly fs: FileSystem;
  readonly store: HarnessLifecycleStore;
  readonly adapters: Dirijen['adapters'];
  readonly servicesLayer: Layer.Layer<HarnessControlServices>;
  readonly log: ManagerLog;
}

export interface ManagerState {
  readonly entries: Map<string, HarnessEntry>;
  readonly persist: (record: HarnessStateRecord) => void;
  readonly cancelHookError: (reason: string) => HttpError;
  readonly stateCancelError: (reason: string) => HttpError;
  readonly snapshotOf: (entry: HarnessEntry) => Promise<ManagedAdapterSnapshot>;
  readonly entryFor: (id: string) => HarnessEntry;
  readonly instantiateAndSwap: (
    entry: HarnessEntry,
    candidateDiscovered?: DiscoveredHarness,
  ) => Promise<boolean>;
  readonly unload: (entry: HarnessEntry, unloadOpts?: { force?: boolean }) => Promise<void>;
  readonly upsertDiscovered: (discovered: DiscoveredHarness) => Promise<HarnessEntry>;
  readonly refreshDiscovery: () => Promise<DiscoveredHarness[]>;
}

export function createManagerState(input: ManagerStateInput): ManagerState {
  const { options, fs, store, adapters, servicesLayer, log } = input;
  const { cwd } = options;
  const entries = new Map<string, HarnessEntry>();

  const persist = (record: HarnessStateRecord): void => {
    store.save({ ...record, updatedAt: Date.now() });
  };

  const cancelHookError = (reason: string): HttpError => new HttpError(400, 'INVALID_BODY', reason);
  const stateCancelError = (reason: string): HttpError => new HttpError(409, 'INVALID_STATE', reason);

  const snapshotOf = async (entry: HarnessEntry): Promise<ManagedAdapterSnapshot> => {
    const adapterInfo: DecoratedAdapterInfo | null =
      entry.adapter === null
        ? null
        : await adapters
            .get(entry.id)
            .then((info) => ({ ...info, iconUrls: entry.iconUrls }))
            .catch(() => null);
    const description = entry.manifest?.description ?? entry.adapter?.description;
    return {
      id: entry.id,
      displayName: entry.manifest?.displayName ?? entry.adapter?.name ?? formatIdentifierLabel(entry.id),
      ...(description === undefined ? {} : { description }),
      version: entry.version,
      contractVersion: entry.manifest?.contractVersion ?? CONTRACT_VERSION,
      source: entry.source,
      sourcePath: entry.sourcePath,
      enabled: entry.record.enabled,
      status: managedStatusOf(entry),
      error: entry.error,
      iconUrls: entry.iconUrls,
      settings: entry.record.settings,
      settingsSchema: entry.manifest?.settingsSchema ?? null,
      adapterInfo,
      probe: adapterInfo?.probe ?? entry.probe,
    };
  };

  const entryFor = (id: string): HarnessEntry => {
    const entry = entries.get(id);
    if (entry === undefined) {
      throw new HttpError(404, 'ADAPTER_NOT_FOUND', `no managed harness '${id}'`);
    }
    return entry;
  };

  /**
   * Instantiate `entry` from disk (or use `entry.provided`) and hot-swap it into
   * core WITHOUT tearing down an existing active adapter or running turns first.
   */
  const instantiateAndSwap = async (
    entry: HarnessEntry,
    candidateDiscovered: DiscoveredHarness | undefined = entry.discovered,
  ): Promise<boolean> => {
    const program = Effect.gen(function* () {
      const registry = yield* AdapterRegistryService;
      const adapter =
        entry.provided ??
        (candidateDiscovered === undefined
          ? null
          : (yield* loadHarnessEffect(candidateDiscovered, entry.record.settings)).adapter);
      if (adapter === null) {
        return yield* Effect.fail(new HarnessExportMissingError({ harnessId: entry.id }));
      }
      yield* Effect.tryPromise({
        try: () => registry.register(adapter, { source: entry.source }),
        catch: (cause) => new HarnessRegisterError({ harnessId: entry.id, cause }),
      });
      return adapter;
    });
    const exit = await Effect.runPromiseExit(program.pipe(Effect.provide(servicesLayer)));
    if (Exit.isSuccess(exit)) {
      entry.adapter = exit.value;
      entry.error = null;
      if (entry.record.lastError !== null) {
        entry.record = { ...entry.record, lastError: null };
        persist(entry.record);
      }
      return true;
    }
    const expected = Cause.findErrorOption(exit.cause);
    if (Option.isSome(expected)) {
      entry.error = formatHarnessActivationFailure(expected.value);
      log('warn', `harness '${entry.id}' failed to load`, { error: entry.error });
      entry.record = { ...entry.record, lastError: entry.error };
      persist(entry.record);
      return false;
    }
    // A defect is a host/harness bug, not a load failure: log the full cause and
    // propagate instead of masking it as a persisted validation error.
    log('error', `harness '${entry.id}' crashed while loading`, {
      cause: Cause.pretty(exit.cause),
    });
    throw Cause.squash(exit.cause);
  };

  const unload = async (entry: HarnessEntry, unloadOpts: { force?: boolean } = {}): Promise<void> => {
    if (entry.adapter === null) return;
    try {
      await adapters.unregister(entry.id, unloadOpts);
    } catch (error) {
      throw new HttpError(
        409,
        'ADAPTER_ACTIVE',
        errorMessage(error),
        'Interrupt the running turn, or disable with force.',
      );
    }
    entry.adapter = null;
  };

  const upsertDiscovered = async (discovered: DiscoveredHarness): Promise<HarnessEntry> => {
    const iconUrls = await computeIconUrls(discovered.id, discovered, fs);
    const existing = entries.get(discovered.id);
    if (existing !== undefined && existing.origin === 'discovered') {
      existing.discovered = discovered;
      existing.iconUrls = iconUrls;
      existing.manifest = discovered.manifest;
      existing.version = discovered.version;
      existing.sourcePath = discovered.root;
      return existing;
    }
    const record = store.load(discovered.id) ?? defaultRecord(discovered.id);
    const entry: HarnessEntry = {
      id: discovered.id,
      source: discovered.source,
      sourcePath: discovered.root,
      origin: 'discovered',
      discovered,
      iconUrls,
      manifest: discovered.manifest,
      version: discovered.version,
      record,
      adapter: null,
      probe: null,
      error: record.lastError,
    };
    entries.set(discovered.id, entry);
    return entry;
  };

  /** Re-discover from the roots and add anything new. */
  const refreshDiscovery = async (): Promise<DiscoveredHarness[]> => {
    const discovered = await discoverHarnesses(options.sources, {
      cwd,
      fs,
      noDefaultAdapters: options.noDefaultAdapters ?? false,
      onDiagnostic: (failure) =>
        log('warn', 'harness candidate skipped', {
          reason: failure._tag,
          detail: formatHarnessDiscoveryFailure(failure),
        }),
    });
    for (const candidate of discovered) await upsertDiscovered(candidate);
    return discovered;
  };

  return {
    entries,
    persist,
    cancelHookError,
    stateCancelError,
    snapshotOf,
    entryFor,
    instantiateAndSwap,
    unload,
    upsertDiscovered,
    refreshDiscovery,
  };
}
