/**
 * Harness-manager preview and probe operations.
 */
import { CONTRACT_VERSION } from '@dirijen/protocol';
import type {
  AdapterInstallPreview,
  AdapterInstallRequest,
  AdapterToggleResponse,
  ManagedAdapterSnapshot,
} from '@dirijen/web-sdk';
import { HttpError } from '@dirijen/web-sdk/server';
import type { DiscoveredHarness } from '../discovery.ts';
import { loadHarness } from '../loader.ts';
import type { AdapterHarnessManagerOptions } from './contracts.ts';
import { adapterToggleResponse, toggleResult } from './envelope.ts';
import type { HarnessOperationCoordinator } from './operations.ts';
import { executeSerializedHarnessOperation } from './operations.ts';
import type { HarnessEntry } from './shared.ts';

export interface ManagerProbeDeps {
  readonly operations: HarnessOperationCoordinator;
  readonly options: AdapterHarnessManagerOptions;
  readonly entryFor: (id: string) => HarnessEntry;
  readonly adapters: {
    refresh(id: string): Promise<{ probe: ManagedAdapterSnapshot['probe'] }>;
  };
  readonly snapshotOf: (entry: HarnessEntry) => Promise<ManagedAdapterSnapshot>;
  readonly stateCancelError: (reason: string) => HttpError;
  readonly resolveLocal: (request: AdapterInstallRequest) => Promise<DiscoveredHarness>;
}

export function createManagerProbe(deps: ManagerProbeDeps) {
  const { operations, options, entryFor, adapters, snapshotOf, stateCancelError, resolveLocal } = deps;

  const preview = async (request: AdapterInstallRequest): Promise<AdapterInstallPreview> => {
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
  };

  const probe = async (id: string): Promise<AdapterToggleResponse> => {
    entryFor(id);
    const after = await executeSerializedHarnessOperation(operations, {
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
        return toggleResult(snapshot);
      },
    });
    return adapterToggleResponse(after);
  };

  return { preview, probe };
}
