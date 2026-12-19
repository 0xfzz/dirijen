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

import { randomBytes } from 'node:crypto';
import { rename, rm, stat } from 'node:fs/promises';
import type { AdapterInfo, AdapterSource, AgentAdapter, Dirijen, ProbeResult } from '@dirijen/protocol';
import { CONTRACT_VERSION } from '@dirijen/protocol';
import type {
  AdapterIconUrls,
  AdapterInstallPreview,
  AdapterInstallRequest,
  AdapterInstallResponse,
  AdapterToggleResponse,
  DecoratedAdapterInfo,
  DirijenAdapterManifest,
  ManagedAdapterSnapshot,
  ManagedAdapterStatus,
  PluginSettingsSchema,
} from '@dirijen/web-sdk';
import { ADAPTER_SOURCE_RANK } from '@dirijen/web-sdk/adapters';
import type { PluginHarnessProvider, ServerHookPipeline, SqlDatabase } from '@dirijen/web-sdk/server';
import { executeHookedOperation, HttpError, validatePluginSettings } from '@dirijen/web-sdk/server';
import { Cause, Effect, Exit, FiberSet, type Layer, Option, Scope } from 'effect';
import { runEffectHttp } from '../effect-bridge.ts';
import type { LogBuffer } from '../log-buffer.ts';
import { type ContainedIconAsset, computeIconUrls, readContainedIcon } from './assets.ts';
import {
  type DiscoveredHarness,
  describeHarnessPath,
  discoverHarnesses,
  type HarnessSource,
} from './discovery.ts';
import {
  formatHarnessActivationFailure,
  formatHarnessDiscoveryFailure,
  formatHarnessLoadFailure,
  HarnessExportMissingError,
  type HarnessLoadFailure,
  HarnessRegisterError,
} from './errors.ts';
import { classifyInstallSource, packageRootOf } from './installer.ts';
import { loadHarness, loadHarnessEffect } from './loader.ts';
import {
  AdapterRegistryService,
  createHarnessControlLayer,
  type HarnessControlServices,
  HarnessStorageService,
  HarnessStoreService,
} from './services.ts';
import {
  createFsHarnessStorage,
  type HarnessStoragePort,
  isModuleFile,
  userAdaptersDirFromSources,
} from './storage.ts';
import { createSqliteHarnessStore, type HarnessLifecycleStore, type HarnessStateRecord } from './store.ts';

export type { HarnessSource } from './discovery.ts';

export interface AdapterHarnessManagerOptions {
  /** Core adapter registry; optional when a `services` Layer supplies it. */
  readonly dirijen?: Dirijen;
  /** SQLite handle; optional when `store` or a `services` Layer is supplied. */
  readonly db?: SqlDatabase;
  readonly sources: readonly HarnessSource[];
  /** Working directory used to resolve relative install paths. */
  readonly cwd: string;
  /** `--no-default-adapters`: discovery already skipped builtins; kept for reporting. */
  readonly noDefaultAdapters?: boolean;
  readonly hooks?: ServerHookPipeline;
  readonly logBuffer?: LogBuffer;
  /** Install/uninstall storage; defaults to the user-tier directory. */
  readonly storage?: HarnessStoragePort;
  /** Overridable lifecycle store for tests. */
  readonly store?: HarnessLifecycleStore;
  /**
   * Complete override for the control-plane ports. When omitted, a Layer is
   * built from `store`/`storage`/`adapters` (or their defaults).
   */
  readonly services?: Layer.Layer<HarnessControlServices>;
}

/** One harness the manager is tracking, whether or not it loaded. */
interface HarnessEntry {
  readonly id: string;
  source: AdapterSource;
  sourcePath: string;
  readonly origin: 'discovered' | 'plugin';
  readonly pluginId?: string;
  discovered?: DiscoveredHarness;
  iconUrls: AdapterIconUrls | null;
  manifest: DirijenAdapterManifest | null;
  version: string;
  record: HarnessStateRecord;
  /** The live adapter, once it is registered with core. */
  adapter: AgentAdapter | null;
  /** A plugin-contributed adapter that needs no module load. */
  provided?: AgentAdapter;
  probe: ProbeResult | null;
  error: string | null;
}

function defaultRecord(id: string, settings: Record<string, unknown> = {}): HarnessStateRecord {
  return {
    id,
    enabled: true,
    priority: 0,
    settings,
    packageSpec: null,
    lastError: null,
    updatedAt: Date.now(),
  };
}

function formatLabel(id: string): string {
  return id
    .split(/[-_]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

/** Compile-time exhaustive mapper from typed load failures to HTTP errors. */
function harnessLoadFailureToHttp(failure: HarnessLoadFailure): HttpError {
  switch (failure._tag) {
    case 'HarnessEntryEscapedError':
    case 'HarnessModuleImportError':
    case 'HarnessFactoryError':
    case 'HarnessExportMissingError':
      return new HttpError(400, 'INVALID_BODY', formatHarnessLoadFailure(failure));
    case 'HarnessAmbiguousExportError':
      return new HttpError(409, 'INVALID_STATE', formatHarnessLoadFailure(failure));
  }
}

interface EntrySnapshot {
  readonly discovered: DiscoveredHarness | undefined;
  readonly iconUrls: AdapterIconUrls | null;
  readonly manifest: DirijenAdapterManifest | null;
  readonly version: string;
  readonly sourcePath: string;
  readonly source: AdapterSource;
  readonly record: HarnessStateRecord;
  readonly probe: ProbeResult | null;
  readonly error: string | null;
  readonly provided: AgentAdapter | undefined;
}

export interface AdapterHarnessManager {
  readonly sources: readonly HarnessSource[];
  readonly noDefaultAdapters: boolean;
  /** Discover, then load and register every enabled harness. */
  start(): Promise<void>;
  list(): Promise<ManagedAdapterSnapshot[]>;
  get(id: string): Promise<ManagedAdapterSnapshot>;
  /** Icon URLs for any known harness, for `/api/info` decoration. */
  iconUrlsFor(id: string): AdapterIconUrls | null;
  /** `AdapterInfo` plus the host-resolved icon URLs. */
  decorate(info: AdapterInfo): DecoratedAdapterInfo;
  /** Serve one icon file from a harness root, contained and size-bounded. */
  readIcon(id: string, relPath: string): Promise<ContainedIconAsset | null>;
  /** A `harness:provider` plugin's contribution; returns a disposer. */
  registerPluginProvider(pluginId: string, provider: PluginHarnessProvider): () => void;
  preview(request: AdapterInstallRequest): Promise<AdapterInstallPreview>;
  install(request: AdapterInstallRequest): Promise<AdapterInstallResponse>;
  enable(id: string): Promise<AdapterToggleResponse>;
  disable(id: string, opts?: { force?: boolean }): Promise<AdapterToggleResponse>;
  reload(id: string): Promise<AdapterToggleResponse>;
  probe(id: string): Promise<AdapterToggleResponse>;
  updateSettings(id: string, settings: Record<string, unknown>): Promise<AdapterToggleResponse>;
  uninstall(id: string): Promise<{ removed: boolean }>;
  /** Stop every plugin contribution (shutdown). */
  dispose(): Promise<void>;
}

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

  const statusOf = (entry: HarnessEntry): ManagedAdapterStatus => {
    if (entry.error !== null) return 'error';
    if (!entry.record.enabled) return 'disabled';
    return entry.adapter !== null ? 'active' : 'disabled';
  };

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
      displayName: entry.manifest?.displayName ?? entry.adapter?.name ?? formatLabel(entry.id),
      ...(description === undefined ? {} : { description }),
      version: entry.version,
      contractVersion: entry.manifest?.contractVersion ?? CONTRACT_VERSION,
      source: entry.source,
      sourcePath: entry.sourcePath,
      enabled: entry.record.enabled,
      status: statusOf(entry),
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
        error instanceof Error ? error.message : String(error),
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

  const validateSettings = (
    manifest: DirijenAdapterManifest | null,
    raw: Record<string, unknown> | undefined,
  ): Record<string, unknown> => {
    const schema: PluginSettingsSchema | null = manifest?.settingsSchema ?? null;
    const validated = validatePluginSettings(schema ?? undefined, raw ?? {});
    if (!validated.ok) throw new HttpError(400, 'INVALID_BODY', validated.problems.join('; '));
    return validated.value;
  };

  const snapshotEntry = (entry: HarnessEntry): EntrySnapshot => ({
    discovered: entry.discovered,
    iconUrls: entry.iconUrls,
    manifest: entry.manifest,
    version: entry.version,
    sourcePath: entry.sourcePath,
    source: entry.source,
    record: entry.record,
    probe: entry.probe,
    error: entry.error,
    provided: entry.provided,
  });

  const restoreEntry = (entry: HarnessEntry, snapshot: EntrySnapshot): void => {
    if (snapshot.discovered === undefined) delete entry.discovered;
    else entry.discovered = snapshot.discovered;
    entry.iconUrls = snapshot.iconUrls;
    entry.manifest = snapshot.manifest;
    entry.version = snapshot.version;
    entry.sourcePath = snapshot.sourcePath;
    entry.source = snapshot.source;
    entry.record = snapshot.record;
    entry.probe = snapshot.probe;
    entry.error = snapshot.error;
    if (snapshot.provided === undefined) delete entry.provided;
    else entry.provided = snapshot.provided;
  };

  /** Materialise an install transactionally: stage+verify, swap atomically, activate, or roll back. */
  const installDiscovered = async (
    discovered: DiscoveredHarness,
    request: AdapterInstallRequest,
    placement: { copyFrom?: string; packageSpec?: string },
  ): Promise<AdapterInstallResponse> => {
    const after = await executeHookedOperation({
      hooks: options.hooks,
      beforeHook: 'adapter.beforeInstall',
      afterHook: 'adapter.afterInstall',
      cancelError: cancelHookError,
      input: {
        adapterId: discovered.id,
        source: discovered.root,
        overwrite: request.overwrite === true,
        preview: request.preview === true,
        ...(request.settings !== undefined ? { settings: request.settings } : {}),
      },
      async run(resolved) {
        let sourceDiscovered = discovered;
        let copyFrom = placement.copyFrom;
        if (resolved.source !== discovered.root && placement.packageSpec === undefined) {
          const reResolved = await describeHarnessPath(resolved.source, discovered.source);
          if (reResolved === null) {
            throw new HttpError(
              400,
              'INVALID_BODY',
              `'${resolved.source}' is not a harness: no dirijen.adapter.json and no module entry`,
            );
          }
          sourceDiscovered = reResolved;
          copyFrom = resolved.source;
        }
        const effectiveId = resolved.adapterId || sourceDiscovered.id;
        const effectiveDiscovered =
          effectiveId === sourceDiscovered.id ? sourceDiscovered : { ...sourceDiscovered, id: effectiveId };
        const settings = validateSettings(
          effectiveDiscovered.manifest,
          resolved.settings ?? request.settings,
        );
        const existing = entries.get(effectiveId);
        if (existing !== undefined && existing.source === 'builtin') {
          throw new HttpError(
            400,
            'INVALID_BODY',
            `'${effectiveId}' is a builtin harness and cannot be replaced`,
          );
        }
        if (existing !== undefined && existing.adapter !== null && !resolved.overwrite) {
          throw new HttpError(
            409,
            'ADAPTER_EXISTS',
            `harness '${effectiveId}' is already installed`,
            'Pass overwrite: true to replace it.',
          );
        }
        if (copyFrom !== undefined && storage.targetFor(effectiveId) === null) {
          throw new HttpError(400, 'INVALID_BODY', 'no managed adapter directory is configured');
        }

        let stagedPath: string | null = null;
        let stagedTarget: DiscoveredHarness | null = null;
        let managedPath: string | null = null;
        let backupPath: string | null = null;
        let swapped = false;
        let existingUnloaded = false;
        let entryTouched = false;
        const previousEntry = existing;
        const previousSnapshot = existing === undefined ? null : snapshotEntry(existing);

        try {
          // Validate the incoming module BEFORE touching the working install or
          // staging temp files; copied modules are verified again from staging.
          await runEffectHttp(loadHarnessEffect(effectiveDiscovered, settings), {
            mapError: harnessLoadFailureToHttp,
            logBuffer: options.logBuffer,
            label: `install of harness '${effectiveId}'`,
          });
          if (copyFrom !== undefined) {
            const managed = storage.targetFor(effectiveId);
            if (managed === null) {
              throw new HttpError(400, 'INVALID_BODY', 'no managed adapter directory is configured');
            }
            managedPath = managed;
            const staging = `${managed}.staging-${Date.now()}-${randomBytes(4).toString('hex')}`;
            try {
              const info = await stat(copyFrom);
              if (info.isDirectory()) await storage.installDirectory(copyFrom, staging);
              else if (isModuleFile(copyFrom)) await storage.installModule(copyFrom, staging);
              else throw new HttpError(400, 'INVALID_BODY', 'source must be a directory or a module file');
              const copied = await describeHarnessPath(staging, 'user');
              if (copied === null) {
                throw new HttpError(400, 'INVALID_BODY', 'the installed copy has no loadable module entry');
              }
              const verifiedTarget = effectiveId === copied.id ? copied : { ...copied, id: effectiveId };
              // Verify the copied module from staging BEFORE moving/removing the
              // currently working install.
              await runEffectHttp(loadHarnessEffect(verifiedTarget, settings), {
                mapError: harnessLoadFailureToHttp,
                logBuffer: options.logBuffer,
                label: `install of harness '${effectiveId}'`,
              });
              stagedPath = staging;
              stagedTarget = verifiedTarget;
            } catch (error) {
              await storage.uninstall(staging).catch(() => false);
              throw error;
            }
          }

          if (existing !== undefined) {
            await unload(existing, { force: true });
            existingUnloaded = true;
          }

          let target = effectiveDiscovered;
          if (stagedPath !== null && stagedTarget !== null && managedPath !== null) {
            const hadManaged = (await stat(managedPath).catch(() => null)) !== null;
            if (hadManaged) {
              backupPath = `${managedPath}.rollback-${Date.now()}-${randomBytes(4).toString('hex')}`;
              await rename(managedPath, backupPath);
            }
            try {
              await rename(stagedPath, managedPath);
            } catch (error) {
              if (backupPath !== null) await rename(backupPath, managedPath).catch(() => undefined);
              backupPath = null;
              throw error;
            }
            swapped = true;
            stagedPath = null;
            const copied = await describeHarnessPath(managedPath, 'user');
            if (copied === null) {
              throw new HttpError(400, 'INVALID_BODY', 'the installed copy has no loadable module entry');
            }
            target = effectiveId === copied.id ? copied : { ...copied, id: effectiveId };
          }

          const entry = await upsertDiscovered(target);
          entryTouched = true;
          entry.source = placement.packageSpec === undefined ? 'user' : 'npm';
          entry.record = {
            ...entry.record,
            enabled: true,
            settings,
            packageSpec: placement.packageSpec ?? null,
            lastError: null,
          };
          const activated = await instantiateAndSwap(entry);
          if (!activated) {
            throw new HttpError(
              400,
              'INVALID_BODY',
              entry.error ?? `failed to load harness '${effectiveId}'`,
            );
          }
          persist(entry.record);
          if (backupPath !== null) {
            await rm(backupPath, { recursive: true, force: true }).catch(() => undefined);
            backupPath = null;
          }
          entry.probe = await adapters
            .get(entry.id)
            .then((info) => info.probe)
            .catch(() => null);

          const snapshot = await snapshotOf(entry);
          return {
            result: snapshot,
            afterPayload: { adapter: snapshot, restartRequired: false as const },
          };
        } catch (error) {
          if (stagedPath !== null) {
            await storage.uninstall(stagedPath).catch(() => false);
          }
          if (swapped && managedPath !== null) {
            await rm(managedPath, { recursive: true, force: true }).catch(() => undefined);
            if (backupPath !== null) {
              await rename(backupPath, managedPath).catch(() => undefined);
            }
          } else if (backupPath !== null && managedPath !== null) {
            const hasManaged = (await stat(managedPath).catch(() => null)) !== null;
            if (!hasManaged) await rename(backupPath, managedPath).catch(() => undefined);
          }
          const currentEntry = entries.get(effectiveId);
          if (existingUnloaded && previousEntry !== undefined && previousSnapshot !== null) {
            if (currentEntry?.adapter !== null && currentEntry !== undefined) {
              await adapters.unregister(effectiveId, { force: true }).catch(() => false);
            }
            restoreEntry(previousEntry, previousSnapshot);
            previousEntry.adapter = null;
            entries.set(effectiveId, previousEntry);
            persist(previousEntry.record);
            if (previousEntry.record.enabled) {
              await instantiateAndSwap(previousEntry).catch((restoreError: unknown) => {
                log('error', `failed to restore harness '${effectiveId}' after failed install`, {
                  cause: restoreError instanceof Error ? restoreError.message : String(restoreError),
                });
              });
            }
          } else if (previousEntry === undefined && entryTouched) {
            if (currentEntry?.adapter !== null && currentEntry !== undefined) {
              await adapters.unregister(effectiveId, { force: true }).catch(() => false);
            }
            entries.delete(effectiveId);
            store.remove(effectiveId);
          }
          throw error;
        }
      },
    });

    return {
      adapter: after.adapter as ManagedAdapterSnapshot,
      preview: null,
      restartRequired: after.restartRequired,
    };
  };

  const resolveLocal = async (request: AdapterInstallRequest): Promise<DiscoveredHarness> => {
    const target = await classifyInstallSource(request.source, cwd, request.kind);
    if (target.kind === 'package') {
      throw new HttpError(
        400,
        'INVALID_BODY',
        'preview needs a local directory or module file; install a package, then probe it',
      );
    }
    const discovered = await describeHarnessPath(target.path, 'user');
    if (discovered === null) {
      throw new HttpError(
        400,
        'INVALID_BODY',
        `'${request.source}' is not a harness: no dirijen.adapter.json and no module entry`,
      );
    }
    return discovered;
  };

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

    registerPluginProvider(pluginId, provider) {
      const placed = new Map<string, { entry: HarnessEntry; displaced?: HarnessEntry }>();
      let disposed = false;

      const place = async (adapter: AgentAdapter): Promise<void> => {
        if (disposed) return;
        const id = adapter.id;
        const existing = entries.get(id);
        if (existing !== undefined && ADAPTER_SOURCE_RANK[existing.source] < ADAPTER_SOURCE_RANK.plugin) {
          log(
            'info',
            `plugin '${pluginId}' adapter '${id}' shadowed by higher-precedence '${existing.source}'`,
          );
          return;
        }
        const displaced = existing !== undefined && existing.origin !== 'plugin' ? existing : undefined;
        const entry: HarnessEntry = {
          id,
          source: 'plugin',
          sourcePath: '',
          origin: 'plugin',
          pluginId,
          iconUrls: null,
          manifest: null,
          version: `${CONTRACT_VERSION}.0.0`,
          record: defaultRecord(id),
          adapter: null,
          provided: adapter,
          probe: null,
          error: null,
        };
        entries.set(id, entry);
        placed.set(id, displaced !== undefined ? { entry, displaced } : { entry });
        await instantiateAndSwap(entry);
        if (disposed && entries.get(id) === entry) {
          if (entry.adapter !== null) {
            await adapters.unregister(id, { force: true }).catch(() => false);
          }
          if (displaced !== undefined) {
            entries.set(id, displaced);
            if (displaced.record.enabled) await instantiateAndSwap(displaced);
          } else {
            entries.delete(id);
          }
        }
      };

      const initPromise = (async () => {
        if (provider.createAdapters !== undefined) {
          const adapters = await provider.createAdapters();
          for (const adapter of adapters) await place(adapter);
          return;
        }
        if (provider.createAdapterSpecs !== undefined) {
          const specs = await provider.createAdapterSpecs();
          if (disposed) return;
          const { defineExecAdapter } = await import('@dirijen/exec');
          for (const spec of specs) await place(defineExecAdapter(spec as never));
          return;
        }
        if (disposed) return;
        const existing = entries.get(provider.id);
        // Never overwrite a live or discovered entry with an informational-only
        // provider that carries no adapter implementation (`adapter: null`).
        if (existing !== undefined) {
          return;
        }
        const displaced: HarnessEntry | undefined = undefined;
        const entry: HarnessEntry = {
          id: provider.id,
          source: 'plugin',
          sourcePath: '',
          origin: 'plugin',
          pluginId,
          iconUrls: null,
          manifest:
            provider.displayName === undefined && provider.description === undefined
              ? null
              : {
                  id: provider.id,
                  displayName: provider.displayName ?? formatLabel(provider.id),
                  ...(provider.description === undefined ? {} : { description: provider.description }),
                  contractVersion: CONTRACT_VERSION,
                  entry: '',
                },
          version: `${CONTRACT_VERSION}.0.0`,
          record: { ...defaultRecord(provider.id), enabled: true },
          adapter: null,
          probe: null,
          error: null,
        };
        entries.set(provider.id, entry);
        placed.set(provider.id, displaced !== undefined ? { entry, displaced } : { entry });
      })().catch((error: unknown) => {
        log('warn', `plugin '${pluginId}' harness provider '${provider.id}' failed`, {
          error: error instanceof Error ? error.message : String(error),
        });
      });

      return () => {
        disposed = true;
        const task = (async () => {
          await initPromise;
          for (const [id, { entry, displaced }] of placed.entries()) {
            if (entries.get(id) !== entry) continue;
            if (entry.adapter !== null) {
              await adapters.unregister(id, { force: true }).catch(() => false);
            }
            if (displaced !== undefined) {
              entries.set(id, displaced);
              if (displaced.record.enabled) await instantiateAndSwap(displaced);
            } else {
              entries.delete(id);
            }
          }
          placed.clear();
        })();
        const fiber = Effect.runFork(
          Effect.tryPromise(() => task).pipe(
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
    },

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
