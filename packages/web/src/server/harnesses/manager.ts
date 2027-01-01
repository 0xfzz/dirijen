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

import { type FileSystem, nodeFileSystem } from '@dirijen/platform/fs';
import type { AdapterInstallRequest } from '@dirijen/web-sdk';
import { HttpError } from '@dirijen/web-sdk/server';
import * as Cause from 'effect/Cause';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as FiberSet from 'effect/FiberSet';
import * as Scope from 'effect/Scope';
import { createNodeModuleResolver } from '../module-resolver.ts';
import { computeIconUrls, readContainedIcon } from './assets.ts';
import { type DiscoveredHarness, describeHarnessPath } from './discovery.ts';
import { classifyInstallSource, packageRootOf } from './installer.ts';
import { entrySourcePath } from './manager/entry.ts';
import { adapterToggleResponse, toggleResult } from './manager/envelope.ts';
import { createManagerInstall } from './manager/install.ts';
import {
  createHarnessOperationCoordinator,
  executeSerializedHarnessOperation,
} from './manager/operations.ts';
import { createPluginProviderRegistrar } from './manager/plugin-providers.ts';
import { createManagerProbe } from './manager/probe.ts';
import { createManagerSettings } from './manager/settings.ts';
import { resolveLocalHarness } from './manager/shared.ts';
import { createManagerState } from './manager/state.ts';
import {
  AdapterRegistryService,
  createHarnessControlLayer,
  HarnessStorageService,
  HarnessStoreService,
} from './services.ts';
import { createFsHarnessStorage, userAdaptersDirFromSources } from './storage.ts';
import { createSqliteHarnessStore } from './store.ts';

export type { HarnessSource } from './discovery.ts';

import type { AdapterHarnessManager, AdapterHarnessManagerOptions } from './manager/contracts.ts';

export type { AdapterHarnessManager, AdapterHarnessManagerOptions } from './manager/contracts.ts';

export async function createAdapterHarnessManager(
  options: AdapterHarnessManagerOptions,
): Promise<AdapterHarnessManager> {
  const { cwd } = options;
  const operations = createHarnessOperationCoordinator();
  const fs: FileSystem = options.fs ?? nodeFileSystem;
  const moduleResolver = options.moduleResolver ?? createNodeModuleResolver();
  const now = options.now ?? Date.now;
  const defaultStore =
    options.store ?? (options.db !== undefined ? createSqliteHarnessStore(options.db) : undefined);
  const defaultStorage =
    options.storage ?? createFsHarnessStorage(userAdaptersDirFromSources(options.sources), fs);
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
  // Manager-owned Closeable scope: provider disposals are scoped fibers and
  // `dispose()` awaits them before closing, so none outlive the manager.
  const managerScope = await Effect.runPromise(Scope.make());
  const disposals = await Effect.runPromise(FiberSet.make().pipe(Scope.provide(managerScope)));

  const log = (level: 'info' | 'warn' | 'error', message: string, data?: Record<string, unknown>): void => {
    options.logBuffer?.push({ level, source: 'web', message, ...(data ? { data } : {}) });
  };

  const {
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
  } = createManagerState({
    operations,
    options,
    fs,
    store,
    adapters,
    log,
    now,
  });

  const { installDiscovered } = createManagerInstall({
    operations,
    options,
    fs,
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
    resolveLocalHarness(request, cwd, fs);
  const { preview, probe } = createManagerProbe({
    operations,
    options,
    entryFor,
    adapters,
    snapshotOf,
    stateCancelError,
    resolveLocal,
  });
  const { updateSettings } = createManagerSettings({
    operations,
    options,
    entryFor,
    persist,
    snapshotOf,
    instantiateAndSwap,
    cancelHookError,
  });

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
    operations,
    entries,
    instantiateAndSwap,
    adapters,
    log,
    scheduleDisposal,
    now,
  });

  return {
    sources: options.sources,
    noDefaultAdapters: options.noDefaultAdapters ?? false,

    async start() {
      await refreshDiscovery();

      // Package installs have no directory under a discovery root; re-resolve them.
      for (const record of store.all()) {
        const packageSpec = record.packageSpec;
        if (packageSpec === null || entries.has(record.id)) continue;
        await operations.run(record.id, async () => {
          const root = await packageRootOf(packageSpec, cwd, fs, moduleResolver);
          if (root === null) {
            log('warn', `harness '${record.id}' package is no longer installed`, {
              packageSpec: record.packageSpec,
            });
            return;
          }
          const discovered = await describeHarnessPath(root, 'npm', undefined, fs);
          if (discovered === null) return;
          const entry = await upsertDiscovered(discovered);
          entry.record = { ...entry.record, ...record };
        });
      }

      for (const entry of entries.values()) {
        if (!entry.record.enabled) continue;
        await operations.run(entry.id, () => instantiateAndSwap(entry));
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
      return readContainedIcon(entry.discovered, relPath, fs);
    },

    registerPluginProvider,

    preview,

    async install(request) {
      const target = await classifyInstallSource(request.source, cwd, request.kind, fs);
      if (target.kind === 'package') {
        const root = await packageRootOf(target.specifier, cwd, fs, moduleResolver);
        if (root === null) {
          throw new HttpError(404, 'ADAPTER_NOT_FOUND', `package '${target.specifier}' is not installed`);
        }
        const discovered = await describeHarnessPath(root, 'npm', undefined, fs);
        if (discovered === null) {
          throw new HttpError(
            400,
            'INVALID_BODY',
            `'${target.specifier}' exposes no adapter (no dirijen.adapter.json, no module entry)`,
          );
        }
        return installDiscovered(discovered, request, { packageSpec: target.specifier });
      }
      const discovered = await describeHarnessPath(target.path, 'user', undefined, fs);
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
      const after = await executeSerializedHarnessOperation(operations, {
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
          return toggleResult(snapshot);
        },
      });
      return adapterToggleResponse(after);
    },

    async disable(id, disableOpts = {}) {
      entryFor(id);
      const after = await executeSerializedHarnessOperation(operations, {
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
          return toggleResult(snapshot);
        },
      });
      return adapterToggleResponse(after);
    },

    async reload(id) {
      entryFor(id);
      const after = await executeSerializedHarnessOperation(operations, {
        hooks: options.hooks,
        beforeHook: 'adapter.beforeReload',
        afterHook: 'adapter.afterReload',
        cancelError: stateCancelError,
        input: { adapterId: id },
        async run(resolved) {
          const target = entryFor(resolved.adapterId);
          let nextDiscovered = target.discovered;
          if (target.discovered !== undefined) {
            const rediscovered = await describeHarnessPath(
              target.discovered.root,
              target.source,
              undefined,
              fs,
            ).catch(() => null);
            if (rediscovered !== null) {
              nextDiscovered = rediscovered;
            }
          }
          if (target.record.enabled) {
            const swapped = await instantiateAndSwap(target, nextDiscovered);
            if (!swapped) {
              const snapshot = await snapshotOf(target);
              return toggleResult(snapshot);
            }
          }
          if (nextDiscovered !== undefined) {
            target.discovered = nextDiscovered;
            target.iconUrls = await computeIconUrls(target.id, nextDiscovered, fs);
          }
          const snapshot = await snapshotOf(target);
          return toggleResult(snapshot);
        },
      });
      return adapterToggleResponse(after);
    },

    probe,

    updateSettings,

    async uninstall(id) {
      const target = entryFor(id);
      if (target.source === 'builtin') {
        throw new HttpError(400, 'INVALID_BODY', 'a builtin harness cannot be uninstalled');
      }
      const after = await executeSerializedHarnessOperation(operations, {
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
            removed = await storage.uninstall(entrySourcePath(current));
          }
          store.remove(resolved.adapterId);
          entries.delete(resolved.adapterId);
          options.onAdaptersChanged?.(resolved.adapterId);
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
        await operations.run(entry.id, async () => {
          await adapters.unregister(entry.id, { force: true }).catch(() => false);
          entry.adapter = null;
        });
      }
      await Effect.runPromise(Scope.close(managerScope, Exit.void));
    },
  };
}
