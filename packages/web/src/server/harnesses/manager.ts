/**
 * The adapter-harness manager — the control plane for BYO harnesses.
 *
 * One object owns the whole harness lifecycle, and every path into it (CLI
 * flags, a `harness:provider` plugin, an install from the settings UI) ends in
 * `adapters.register` / `adapters.unregister` (interface B).
 *
 * Asset containment lives in `./assets.ts`, install-source resolution lives in
 * `./installer.ts`, and filesystem persistence uses `HarnessStoragePort`.
 */

import { CONTRACT_VERSION, errorMessage } from '@dirijen/protocol';
import type { AdapterInstallRequest, DecoratedAdapterInfo, ManagedAdapterSnapshot } from '@dirijen/web-sdk';
import { formatIdentifierLabel } from '@dirijen/web-sdk';
import { executeHookedOperation, HttpError } from '@dirijen/web-sdk/server';
import { Cause, Effect, Exit, FiberSet, Option, Scope } from 'effect';
import { computeIconUrls, readContainedIcon } from './assets.ts';
import { type DiscoveredHarness, describeHarnessPath, discoverHarnesses } from './discovery.ts';
import {
  formatHarnessActivationFailure,
  formatHarnessDiscoveryFailure,
  HarnessExportMissingError,
  HarnessRegisterError,
} from './errors.ts';
import { classifyInstallSource, packageRootOf } from './installer.ts';
import { loadHarness, loadHarnessEffect } from './loader.ts';
import { createManagerInstall } from './manager/install.ts';
import { createPluginProviderRegistrar } from './manager/plugin-providers.ts';
import { defaultRecord, type HarnessEntry, managedStatusOf, resolveLocalHarness } from './manager/shared.ts';
import {
  AdapterRegistryService,
  createHarnessControlLayer,
  HarnessStorageService,
  HarnessStoreService,
} from './services.ts';
import { createFsHarnessStorage, userAdaptersDirFromSources } from './storage.ts';
import { createSqliteHarnessStore, type HarnessStateRecord } from './store.ts';

export type { HarnessSource } from './discovery.ts';

import type { AdapterHarnessManager, AdapterHarnessManagerOptions } from './manager/contracts.ts';

export type { AdapterHarnessManager, AdapterHarnessManagerOptions } from './manager/contracts.ts';

export async function createAdapterHarnessManager(
  options: AdapterHarnessManagerOptions,
): Promise<AdapterHarnessManager> {
  const { cwd } = options;
  const defaultStore =
    options.store ?? (options.db !== undefined ? createSqliteHarnessStore(options.db) : undefined);
  const defaultStorage =
    options.storage ?? createFsHarnessStorage(userAdaptersDirFromSources(options.sources));
  const defaultAdapters = options.dirijen?.adapters;
  const servicesLayer =
    options.services ??
    (() => {
      if (defaultStore === undefined) {
        throw new Error('harness manager needs `db`, `store`, or a `services` layer');
      }
      if (defaultAdapters === undefined) {
        throw new Error('harness manager needs `dirijen` or a `services` layer');
      }
      return createHarnessControlLayer({
        store: defaultStore,
        storage: defaultStorage,
        adapters: defaultAdapters,
      });
    })();
  const { store, storage, adapters } = await Effect.runPromise(
    Effect.gen(function* () {
      return {
        store: yield* HarnessStoreService,
        storage: yield* HarnessStorageService,
        adapters: yield* AdapterRegistryService,
      };
    }).pipe(Effect.provide(servicesLayer)),
  );
  const entries = new Map<string, HarnessEntry>();
  // Manager-owned Closeable scope: provider disposals are scoped fibers and
  // `dispose()` awaits them before closing, so none outlive the manager.
  const managerScope = await Effect.runPromise(Scope.make());
  const disposals = await Effect.runPromise(FiberSet.make().pipe(Scope.provide(managerScope)));

  const log = (level: 'info' | 'warn' | 'error', message: string, data?: Record<string, unknown>): void => {
    options.logBuffer?.push({ level, source: 'web', message, ...(data ? { data } : {}) });
  };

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
    const iconUrls = await computeIconUrls(discovered.id, discovered);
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

  const { validateSettings, installDiscovered } = createManagerInstall({
    options,
    storage,
    store,
    entries,
    adapters,
    cancelHookError,
    log,
    persist,
    snapshotOf,
    instantiateAndSwap,
    unload,
    upsertDiscovered,
  });

  const resolveLocal = (request: AdapterInstallRequest): Promise<DiscoveredHarness> =>
    resolveLocalHarness(request, cwd);

  const scheduleDisposal = (pluginId: string, task: () => Promise<void>): void => {
    const fiber = Effect.runFork(
      Effect.tryPromise(() => task()).pipe(
        Effect.catchCause((cause) =>
          Effect.sync(() =>
            log('warn', `plugin '${pluginId}' harness provider disposal failed`, {
              cause: Cause.pretty(cause),
            }),
          ),
        ),
      ),
    );
    FiberSet.addUnsafe(disposals, fiber);
  };
  const registerPluginProvider = createPluginProviderRegistrar({
    entries,
    instantiateAndSwap,
    adapters,
    log,
    scheduleDisposal,
  });

  return {
    sources: options.sources,
    noDefaultAdapters: options.noDefaultAdapters ?? false,

    async start() {
      await refreshDiscovery();

      // Package installs have no directory under a discovery root; re-resolve them.
      for (const record of store.all()) {
        if (record.packageSpec === null || entries.has(record.id)) continue;
        const root = await packageRootOf(record.packageSpec, cwd);
        if (root === null) {
          log('warn', `harness '${record.id}' package is no longer installed`, {
            packageSpec: record.packageSpec,
          });
          continue;
        }
        const discovered = await describeHarnessPath(root, 'npm');
        if (discovered === null) continue;
        const entry = await upsertDiscovered(discovered);
        entry.record = { ...entry.record, ...record };
      }

      for (const entry of entries.values()) {
        if (!entry.record.enabled) continue;
        await instantiateAndSwap(entry);
      }
    },

    async list() {
      return Promise.all([...entries.values()].map((entry) => snapshotOf(entry)));
    },

    async get(id) {
      return snapshotOf(entryFor(id));
    },

    iconUrlsFor(id) {
      return entries.get(id)?.iconUrls ?? null;
    },

    decorate(info) {
      const iconUrls = entries.get(info.id)?.iconUrls ?? null;
      return iconUrls === null ? info : { ...info, iconUrls };
    },

    async readIcon(id, relPath) {
      const entry = entryFor(id);
      return readContainedIcon(entry.discovered, relPath);
    },

    registerPluginProvider,

    async preview(request) {
      const discovered = await resolveLocal(request);
      const { adapter } = await loadHarness(discovered, request.settings ?? {});
      const probe = await adapter.probe(undefined).catch(() => null);
      const description = discovered.manifest?.description;
      return {
        id: discovered.id,
        displayName: discovered.manifest?.displayName ?? adapter.name,
        ...(description === undefined ? {} : { description }),
        version: discovered.version,
        contractVersion: discovered.manifest?.contractVersion ?? CONTRACT_VERSION,
        tier: adapter.tier,
        capabilities: adapter.capabilities,
        probe,
        settingsSchema: discovered.manifest?.settingsSchema ?? null,
        source: discovered.root,
      };
    },

    async install(request) {
      const target = await classifyInstallSource(request.source, cwd, request.kind);
      if (target.kind === 'package') {
        const root = await packageRootOf(target.specifier, cwd);
        if (root === null) {
          throw new HttpError(404, 'ADAPTER_NOT_FOUND', `package '${target.specifier}' is not installed`);
        }
        const discovered = await describeHarnessPath(root, 'npm');
        if (discovered === null) {
          throw new HttpError(
            400,
            'INVALID_BODY',
            `'${target.specifier}' exposes no adapter (no dirijen.adapter.json, no module entry)`,
          );
        }
        return installDiscovered(discovered, request, { packageSpec: target.specifier });
      }
      const discovered = await describeHarnessPath(target.path, 'user');
      if (discovered === null) {
        throw new HttpError(
          400,
          'INVALID_BODY',
          `'${request.source}' is not a harness: no dirijen.adapter.json and no module entry`,
        );
      }
      return installDiscovered(discovered, request, { copyFrom: target.path });
    },

    async enable(id) {
      entryFor(id);
      const after = await executeHookedOperation({
        hooks: options.hooks,
        beforeHook: 'adapter.beforeEnable',
        afterHook: 'adapter.afterEnable',
        cancelError: stateCancelError,
        input: { adapterId: id },
        async run(resolved) {
          const target = entryFor(resolved.adapterId);
          target.record = { ...target.record, enabled: true, lastError: null };
          persist(target.record);
          await instantiateAndSwap(target);
          const snapshot = await snapshotOf(target);
          return {
            result: snapshot,
            afterPayload: { adapter: snapshot, restartRequired: false as const },
          };
        },
      });
      return { adapter: after.adapter as ManagedAdapterSnapshot, restartRequired: after.restartRequired };
    },

    async disable(id, disableOpts = {}) {
      entryFor(id);
      const after = await executeHookedOperation({
        hooks: options.hooks,
        beforeHook: 'adapter.beforeDisable',
        afterHook: 'adapter.afterDisable',
        cancelError: stateCancelError,
        input: { adapterId: id, force: disableOpts.force === true },
        async run(resolved) {
          const target = entryFor(resolved.adapterId);
          await unload(target, { force: resolved.force });
          target.record = { ...target.record, enabled: false };
          persist(target.record);
          const snapshot = await snapshotOf(target);
          return {
            result: snapshot,
            afterPayload: { adapter: snapshot, restartRequired: false as const },
          };
        },
      });
      return { adapter: after.adapter as ManagedAdapterSnapshot, restartRequired: after.restartRequired };
    },

    async reload(id) {
      entryFor(id);
      const after = await executeHookedOperation({
        hooks: options.hooks,
        beforeHook: 'adapter.beforeReload',
        afterHook: 'adapter.afterReload',
        cancelError: stateCancelError,
        input: { adapterId: id },
        async run(resolved) {
          const target = entryFor(resolved.adapterId);
          let nextDiscovered = target.discovered;
          if (target.discovered !== undefined) {
            const rediscovered = await describeHarnessPath(target.discovered.root, target.source).catch(
              () => null,
            );
            if (rediscovered !== null) {
              nextDiscovered = rediscovered;
            }
          }
          if (target.record.enabled) {
            const swapped = await instantiateAndSwap(target, nextDiscovered);
            if (!swapped) {
              const snapshot = await snapshotOf(target);
              return {
                result: snapshot,
                afterPayload: { adapter: snapshot, restartRequired: false as const },
              };
            }
          }
          if (nextDiscovered !== undefined) {
            target.discovered = nextDiscovered;
            target.iconUrls = await computeIconUrls(target.id, nextDiscovered);
            target.manifest = nextDiscovered.manifest;
            target.version = nextDiscovered.version;
          }
          const snapshot = await snapshotOf(target);
          return {
            result: snapshot,
            afterPayload: { adapter: snapshot, restartRequired: false as const },
          };
        },
      });
      return { adapter: after.adapter as ManagedAdapterSnapshot, restartRequired: after.restartRequired };
    },

    async probe(id) {
      entryFor(id);
      const after = await executeHookedOperation({
        hooks: options.hooks,
        beforeHook: 'adapter.beforeProbe',
        afterHook: 'adapter.afterProbe',
        cancelError: stateCancelError,
        input: { adapterId: id },
        async run(resolved) {
          const target = entryFor(resolved.adapterId);
          if (target.adapter === null) {
            throw new HttpError(409, 'ADAPTER_DISABLED', `harness '${target.id}' is not loaded`);
          }
          target.probe = await adapters.refresh(target.id).then((info) => info.probe);
          const snapshot = await snapshotOf(target);
          return {
            result: snapshot,
            afterPayload: { adapter: snapshot, restartRequired: false as const },
          };
        },
      });
      return { adapter: after.adapter as ManagedAdapterSnapshot, restartRequired: after.restartRequired };
    },

    async updateSettings(id, settings) {
      entryFor(id);
      const after = await executeHookedOperation({
        hooks: options.hooks,
        beforeHook: 'adapter.beforeUpdateSettings',
        afterHook: 'adapter.afterUpdateSettings',
        cancelError: cancelHookError,
        input: { adapterId: id, settings },
        async run(resolved) {
          const target = entryFor(resolved.adapterId);
          const validated = validateSettings(target.manifest, resolved.settings);
          const previousRecord = target.record;
          target.record = { ...target.record, settings: validated };
          if (target.record.enabled) {
            const swapped = await instantiateAndSwap(target);
            if (!swapped) {
              // Keep the running adapter and last known-good settings intact if reload fails.
              target.record = { ...previousRecord, lastError: target.error };
              persist(target.record);
              const snapshot = await snapshotOf(target);
              return {
                result: snapshot,
                afterPayload: { adapter: snapshot, restartRequired: false as const },
              };
            }
          }
          persist(target.record);
          const snapshot = await snapshotOf(target);
          return {
            result: snapshot,
            afterPayload: { adapter: snapshot, restartRequired: false as const },
          };
        },
      });
      return { adapter: after.adapter as ManagedAdapterSnapshot, restartRequired: after.restartRequired };
    },

    async uninstall(id) {
      const target = entryFor(id);
      if (target.source === 'builtin') {
        throw new HttpError(400, 'INVALID_BODY', 'a builtin harness cannot be uninstalled');
      }
      const after = await executeHookedOperation({
        hooks: options.hooks,
        beforeHook: 'adapter.beforeUninstall',
        afterHook: 'adapter.afterUninstall',
        cancelError: stateCancelError,
        input: { adapterId: id },
        async run(resolved) {
          const current = entryFor(resolved.adapterId);
          if (current.source === 'builtin') {
            throw new HttpError(400, 'INVALID_BODY', 'a builtin harness cannot be uninstalled');
          }
          await unload(current, { force: true });
          let removed = false;
          if (current.origin === 'discovered' && current.source === 'user') {
            removed = await storage.uninstall(current.sourcePath);
          }
          store.remove(resolved.adapterId);
          entries.delete(resolved.adapterId);
          return {
            result: removed,
            afterPayload: { adapterId: resolved.adapterId, removed },
          };
        },
      });
      return { removed: Boolean(after.removed) };
    },

    async dispose() {
      await Effect.runPromise(FiberSet.awaitEmpty(disposals));
      for (const entry of entries.values()) {
        if (entry.adapter === null) continue;
        await adapters.unregister(entry.id, { force: true }).catch(() => false);
        entry.adapter = null;
      }
      await Effect.runPromise(Scope.close(managerScope, Exit.void));
    },
  };
}
