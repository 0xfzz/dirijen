/**
 * Plugin-contributed harness provider registration and cleanup.
 */

import type { AgentAdapter } from '@dirijen/protocol';
import { CONTRACT_VERSION, errorMessage } from '@dirijen/protocol';
import { formatIdentifierLabel } from '@dirijen/web-sdk';
import { ADAPTER_SOURCE_RANK } from '@dirijen/web-sdk/adapters';
import type { PluginHarnessProvider } from '@dirijen/web-sdk/server';
import { defaultRecord, type HarnessEntry } from './shared.ts';

export interface PluginProviderRegistrarDeps {
  readonly entries: Map<string, HarnessEntry>;
  readonly instantiateAndSwap: (entry: HarnessEntry) => Promise<boolean>;
  readonly adapters: { unregister(id: string, opts?: { force?: boolean }): Promise<unknown> };
  readonly log: (level: 'info' | 'warn' | 'error', message: string, data?: Record<string, unknown>) => void;
  readonly scheduleDisposal: (pluginId: string, task: () => Promise<void>) => void;
  readonly now?: () => number;
}

export function createPluginProviderRegistrar(deps: PluginProviderRegistrarDeps) {
  const { entries, instantiateAndSwap, adapters, log, scheduleDisposal } = deps;
  const now = deps.now ?? Date.now;
  return (pluginId: string, provider: PluginHarnessProvider): (() => void) => {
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
        origin: 'plugin',
        pluginId,
        iconUrls: null,
        pluginMeta: { manifest: null, version: `${CONTRACT_VERSION}.0.0`, sourcePath: '' },
        record: defaultRecord(id, {}, now),
        adapter: null,
        provided: adapter,
        probe: null,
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
        origin: 'plugin',
        pluginId,
        iconUrls: null,
        pluginMeta: {
          manifest:
            provider.displayName === undefined && provider.description === undefined
              ? null
              : {
                  id: provider.id,
                  displayName: provider.displayName ?? formatIdentifierLabel(provider.id),
                  ...(provider.description === undefined ? {} : { description: provider.description }),
                  contractVersion: CONTRACT_VERSION,
                  entry: '',
                },
          version: `${CONTRACT_VERSION}.0.0`,
          sourcePath: '',
        },
        record: { ...defaultRecord(provider.id, {}, now), enabled: true },
        adapter: null,
        probe: null,
      };
      entries.set(provider.id, entry);
      placed.set(provider.id, displaced !== undefined ? { entry, displaced } : { entry });
    })().catch((error: unknown) => {
      log('warn', `plugin '${pluginId}' harness provider '${provider.id}' failed`, {
        error: errorMessage(error),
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
      scheduleDisposal(pluginId, () => task);
    };
  };
}
