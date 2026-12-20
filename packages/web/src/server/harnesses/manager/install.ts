import { randomBytes } from 'node:crypto';
import { type FileSystem, nodeFileSystem } from '@dirijen/platform/fs';
import type { Dirijen } from '@dirijen/protocol';
import { errorMessage } from '@dirijen/protocol';
import type {
  AdapterInstallRequest,
  AdapterInstallResponse,
  DirijenAdapterManifest,
  ManagedAdapterSnapshot,
  PluginSettingsSchema,
} from '@dirijen/web-sdk';
import { executeHookedOperation, HttpError, validatePluginSettings } from '@dirijen/web-sdk/server';
import { runEffectHttp } from '../../effect-bridge.ts';
import { type DiscoveredHarness, describeHarnessPath } from '../discovery.ts';
import { loadHarnessEffect } from '../loader.ts';
import { type HarnessStoragePort, isModuleFile } from '../storage.ts';
import type { HarnessLifecycleStore, HarnessStateRecord } from '../store.ts';
import type { AdapterHarnessManagerOptions } from './contracts.ts';
import { type EntrySnapshot, type HarnessEntry, harnessLoadFailureToHttp } from './shared.ts';

export interface ManagerInstallDeps {
  readonly options: AdapterHarnessManagerOptions;
  readonly fs?: FileSystem;
  readonly storage: HarnessStoragePort;
  readonly store: HarnessLifecycleStore;
  readonly entries: Map<string, HarnessEntry>;
  readonly adapters: Dirijen['adapters'];
  readonly cancelHookError: (reason: string) => HttpError;
  readonly log: (level: 'info' | 'warn' | 'error', message: string, data?: Record<string, unknown>) => void;
  readonly persist: (record: HarnessStateRecord) => void;
  readonly snapshotOf: (entry: HarnessEntry) => Promise<ManagedAdapterSnapshot>;
  readonly instantiateAndSwap: (
    entry: HarnessEntry,
    candidateDiscovered?: DiscoveredHarness,
  ) => Promise<boolean>;
  readonly unload: (entry: HarnessEntry, opts?: { force?: boolean }) => Promise<void>;
  readonly upsertDiscovered: (discovered: DiscoveredHarness) => Promise<HarnessEntry>;
}

export function createManagerInstall(deps: ManagerInstallDeps) {
  const {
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
  } = deps;
  const fs = deps.fs ?? nodeFileSystem;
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
          const reResolved = await describeHarnessPath(resolved.source, discovered.source, undefined, fs);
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
              const info = await fs.stat(copyFrom);
              if (info.isDirectory()) await storage.installDirectory(copyFrom, staging);
              else if (isModuleFile(copyFrom)) await storage.installModule(copyFrom, staging);
              else throw new HttpError(400, 'INVALID_BODY', 'source must be a directory or a module file');
              const copied = await describeHarnessPath(staging, 'user', undefined, fs);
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
            const hadManaged = (await fs.stat(managedPath).catch(() => null)) !== null;
            if (hadManaged) {
              backupPath = `${managedPath}.rollback-${Date.now()}-${randomBytes(4).toString('hex')}`;
              await fs.rename(managedPath, backupPath);
            }
            try {
              await fs.rename(stagedPath, managedPath);
            } catch (error) {
              if (backupPath !== null) await fs.rename(backupPath, managedPath).catch(() => undefined);
              backupPath = null;
              throw error;
            }
            swapped = true;
            stagedPath = null;
            const copied = await describeHarnessPath(managedPath, 'user', undefined, fs);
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
            await fs.rm(backupPath, { recursive: true, force: true }).catch(() => undefined);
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
            await fs.rm(managedPath, { recursive: true, force: true }).catch(() => undefined);
            if (backupPath !== null) {
              await fs.rename(backupPath, managedPath).catch(() => undefined);
            }
          } else if (backupPath !== null && managedPath !== null) {
            const hasManaged = (await fs.stat(managedPath).catch(() => null)) !== null;
            if (!hasManaged) await fs.rename(backupPath, managedPath).catch(() => undefined);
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
                  cause: errorMessage(restoreError),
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

  return { validateSettings, snapshotEntry, restoreEntry, installDiscovered };
}
