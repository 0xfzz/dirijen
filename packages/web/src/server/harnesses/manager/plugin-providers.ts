/**
 * Plugin-contributed harness provider registration and cleanup.
 */

import type { AgentAdapter } from '@dirijen/protocol';
import { CONTRACT_VERSION, errorMessage } from '@dirijen/protocol';
import { formatIdentifierLabel } from '@dirijen/web-sdk';
import { ADAPTER_SOURCE_RANK } from '@dirijen/web-sdk/adapters';
import type { PluginHarnessProvider } from '@dirijen/web-sdk/server';
import type { HarnessOperationCoordinator } from './operations.ts';
import { defaultRecord, type HarnessEntry } from './shared.ts';

export interface PluginProviderRegistrarDeps {
  readonly operations: HarnessOperationCoordinator;
  readonly entries: Map<string, HarnessEntry>;
  readonly instantiateAndSwap: (entry: HarnessEntry) => Promise<boolean>;
  readonly adapters: { unregister(id: string, opts?: { force?: boolean }): Promise<unknown> };
  readonly log: (level: 'info' | 'warn' | 'error', message: string, data?: Record<string, unknown>) => void;
  readonly scheduleDisposal: (pluginId: string, task: () => Promise<void>) => void;
  readonly now?: () => number;
}

interface ProviderPlacement {
  readonly entry: HarnessEntry;
  readonly displaced?: HarnessEntry;
}

function providedHarnessEntry(pluginId: string, adapter: AgentAdapter, now: () => number): HarnessEntry {
  return {
    id: adapter.id,
    source: 'plugin',
    origin: 'plugin',
    pluginId,
    iconUrls: null,
    pluginMeta: { manifest: null, version: `${CONTRACT_VERSION}.0.0`, sourcePath: '' },
    record: defaultRecord(adapter.id, {}, now),
    adapter: null,
    provided: adapter,
    probe: null,
  };
}

function informationalHarnessEntry(
  pluginId: string,
  provider: PluginHarnessProvider,
  now: () => number,
): HarnessEntry {
  const hasDescription = provider.displayName !== undefined || provider.description !== undefined;
  return {
    id: provider.id,
    source: 'plugin',
    origin: 'plugin',
    pluginId,
    iconUrls: null,
    pluginMeta: {
      manifest: hasDescription
        ? {
            id: provider.id,
            displayName: provider.displayName ?? formatIdentifierLabel(provider.id),
            ...(provider.description === undefined ? {} : { description: provider.description }),
            contractVersion: CONTRACT_VERSION,
            entry: '',
          }
        : null,
      version: `${CONTRACT_VERSION}.0.0`,
      sourcePath: '',
    },
    record: { ...defaultRecord(provider.id, {}, now), enabled: true },
    adapter: null,
    probe: null,
  };
}

export function createPluginProviderRegistrar(deps: PluginProviderRegistrarDeps) {
  const { entries, instantiateAndSwap, adapters, log, scheduleDisposal, operations } = deps;
  const now = deps.now ?? Date.now;
  return (pluginId: string, provider: PluginHarnessProvider): (() => void) => {
    const placed = new Map<string, ProviderPlacement>();
    let disposed = false;

    const unregisterLiveAdapter = async (entry: HarnessEntry): Promise<void> => {
      if (entry.adapter === null) return;
      try {
        await adapters.unregister(entry.id, { force: true });
      } catch (error) {
        // Unregistration is best-effort so the previous entry can still be restored.
        log('warn', `plugin '${pluginId}' adapter '${entry.id}' cleanup failed`, {
          error: errorMessage(error),
        });
      }
    };

    const removePlacement = async (id: string, placement: ProviderPlacement): Promise<void> => {
      const { entry, displaced } = placement;
      if (entries.get(id) !== entry) return;
      await unregisterLiveAdapter(entry);
      if (displaced === undefined) {
        entries.delete(id);
        return;
      }
      entries.set(id, displaced);
      if (displaced.record.enabled) await instantiateAndSwap(displaced);
    };

    const placeInLane = async (adapter: AgentAdapter): Promise<void> => {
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
      const entry = providedHarnessEntry(pluginId, adapter, now);
      const placement: ProviderPlacement = displaced === undefined ? { entry } : { entry, displaced };
      entries.set(id, entry);
      placed.set(id, placement);
      await instantiateAndSwap(entry);
      if (disposed) await removePlacement(id, placement);
    };

    const queueProviderOperation = (id: string, step: () => Promise<void>): Promise<void> =>
      operations.run(id, step);

    const place = async (adapter: AgentAdapter): Promise<void> => {
      if (disposed) return;
      await queueProviderOperation(adapter.id, () => placeInLane(adapter));
    };

    const placeAdapterSpecs = async (): Promise<void> => {
      const specs = await provider.createAdapterSpecs?.();
      if (disposed || specs === undefined) return;
      const { defineExecAdapter, isExecSpec } = await import('@dirijen/exec');
      for (const spec of specs) {
        if (!isExecSpec(spec)) {
          log(
            'warn',
            `plugin '${pluginId}' harness provider '${provider.id}' returned an invalid adapter spec`,
          );
          continue;
        }
        await place(defineExecAdapter(spec));
      }
    };

    const placeInformationalProvider = async (): Promise<void> => {
      await queueProviderOperation(provider.id, async () => {
        // Informational-only providers never replace an existing live or discovered entry.
        if (disposed || entries.has(provider.id)) return;
        const entry = informationalHarnessEntry(pluginId, provider, now);
        entries.set(provider.id, entry);
        placed.set(provider.id, { entry });
      });
    };

    const initialize = async (): Promise<void> => {
      if (provider.createAdapters !== undefined) {
        const contributed = await provider.createAdapters();
        for (const adapter of contributed) await place(adapter);
        return;
      }
      if (provider.createAdapterSpecs !== undefined) {
        await placeAdapterSpecs();
        return;
      }
      await placeInformationalProvider();
    };

    const disposePlacements = async (): Promise<void> => {
      const outcomes = await Promise.allSettled(
        [...placed].map(([id, placement]) =>
          queueProviderOperation(id, () => removePlacement(id, placement)),
        ),
      );
      placed.clear();
      const failures = outcomes.flatMap((outcome) => (outcome.status === 'rejected' ? [outcome.reason] : []));
      if (failures.length > 0) {
        throw new AggregateError(
          failures,
          `plugin '${pluginId}' harness provider '${provider.id}' cleanup failed`,
        );
      }
    };

    const initPromise = initialize().catch((error: unknown) => {
      log('warn', `plugin '${pluginId}' harness provider '${provider.id}' failed`, {
        error: errorMessage(error),
      });
    });

    return () => {
      disposed = true;
      const task = (async () => {
        await initPromise;
        await disposePlacements();
      })();
      scheduleDisposal(pluginId, () => task);
    };
  };
}
