/**
 * The adapter-harness manager — the control plane for BYO harnesses.
 *
 * One object owns the whole harness lifecycle, and every path into it (CLI
 * flags, a `harness:provider` plugin, an install from the settings UI) ends in
 * `dirijen.adapters.register` / `dirijen.adapters.unregister` (interface B).
 *
 * Asset containment lives in `./assets.ts`, install-source resolution lives in
 * `./installer.ts`, and filesystem persistence uses `HarnessStoragePort`.
 */

import { stat } from 'node:fs/promises';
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
import type { LogBuffer } from '../log-buffer.ts';
import { type ContainedIconAsset, computeIconUrls, readContainedIcon } from './assets.ts';
import {
  type DiscoveredHarness,
  describeHarnessPath,
  discoverHarnesses,
  type HarnessSource,
} from './discovery.ts';
import { classifyInstallSource, packageRootOf } from './installer.ts';
import { loadHarness } from './loader.ts';
import {
  createFsHarnessStorage,
  type HarnessStoragePort,
  isModuleFile,
  userAdaptersDirFromSources,
} from './storage.ts';
import { createSqliteHarnessStore, type HarnessLifecycleStore, type HarnessStateRecord } from './store.ts';

export type { HarnessSource } from './discovery.ts';

export interface AdapterHarnessManagerOptions {
  readonly dirijen: Dirijen;
  readonly db: SqlDatabase;
  readonly sources: readonly HarnessSource[];
  /** Working directory used to resolve relative install paths. */
  readonly cwd: string;
  /** `--no-default-adapters`: discovery already skipped builtins; kept for reporting. */
  readonly noDefaultAdapters?: boolean;
  readonly hooks?: ServerHookPipeline;
  readonly logBuffer?: LogBuffer;
  /** Install/uninstall storage; defaults to the user-tier directory. */
  readonly storage?: HarnessStoragePort;
  /** Overridable for tests. */
  readonly store?: HarnessLifecycleStore;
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
  const { dirijen, db, cwd } = options;
  const store = options.store ?? createSqliteHarnessStore(db);
  const storage = options.storage ?? createFsHarnessStorage(userAdaptersDirFromSources(options.sources));
  const entries = new Map<string, HarnessEntry>();
  const pendingDisposals = new Set<Promise<void>>();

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
        : await dirijen.adapters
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
    try {
      const adapter =
        entry.provided ??
        (candidateDiscovered === undefined
          ? null
          : (await loadHarness(candidateDiscovered, entry.record.settings)).adapter);
      if (adapter === null) throw new Error('nothing to load: the harness has no module entry');
      await dirijen.adapters.register(adapter, { source: entry.source });
      entry.adapter = adapter;
      entry.error = null;
      if (entry.record.lastError !== null) {
        entry.record = { ...entry.record, lastError: null };
        persist(entry.record);
      }
      return true;
    } catch (error) {
      entry.error = error instanceof Error ? error.message : String(error);
      entry.record = { ...entry.record, lastError: entry.error };
      persist(entry.record);
      log('warn', `harness '${entry.id}' failed to load`, { error: entry.error });
      return false;
    }
  };

  const unload = async (entry: HarnessEntry, unloadOpts: { force?: boolean } = {}): Promise<void> => {
    if (entry.adapter === null) return;
    try {
      await dirijen.adapters.unregister(entry.id, unloadOpts);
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

  /** Materialise an install: copy into the managed directory, then load it. */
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
        // Validate and load the incoming module BEFORE copying over files or
        // unloading an existing working adapter and interrupting active turns.
        try {
          await loadHarness(effectiveDiscovered, settings);
        } catch (error) {
          throw new HttpError(400, 'INVALID_BODY', error instanceof Error ? error.message : String(error));
        }
        if (existing !== undefined) await unload(existing, { force: true });

        let target = effectiveDiscovered;
        if (copyFrom !== undefined) {
          const managed = storage.targetFor(effectiveId);
          if (managed === null) {
            throw new HttpError(400, 'INVALID_BODY', 'no managed adapter directory is configured');
          }
          const info = await stat(copyFrom);
          if (info.isDirectory()) await storage.installDirectory(copyFrom, managed);
          else if (isModuleFile(copyFrom)) await storage.installModule(copyFrom, managed);
          else throw new HttpError(400, 'INVALID_BODY', 'source must be a directory or a module file');
          const copied = await describeHarnessPath(managed, 'user');
          if (copied === null) {
            throw new HttpError(400, 'INVALID_BODY', 'the installed copy has no loadable module entry');
          }
          target = effectiveId === copied.id ? copied : { ...copied, id: effectiveId };
        }

        const entry = await upsertDiscovered(target);
        entry.source = placement.packageSpec === undefined ? 'user' : 'npm';
        entry.record = {
          ...entry.record,
          enabled: true,
          settings,
          packageSpec: placement.packageSpec ?? null,
          lastError: null,
        };
        persist(entry.record);
        await instantiateAndSwap(entry);
        entry.probe = await dirijen.adapters
          .get(entry.id)
          .then((info) => info.probe)
          .catch(() => null);

        const snapshot = await snapshotOf(entry);
        return {
          result: snapshot,
          afterPayload: { adapter: snapshot, restartRequired: false as const },
        };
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
            await dirijen.adapters.unregister(id, { force: true }).catch(() => false);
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
              await dirijen.adapters.unregister(id, { force: true }).catch(() => false);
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
        pendingDisposals.add(task);
        void task.finally(() => pendingDisposals.delete(task));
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
          target.probe = await dirijen.adapters.refresh(target.id).then((info) => info.probe);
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
      await Promise.all([...pendingDisposals]);
      for (const entry of entries.values()) {
        if (entry.adapter === null) continue;
        await dirijen.adapters.unregister(entry.id, { force: true }).catch(() => false);
        entry.adapter = null;
      }
    },
  };
}
