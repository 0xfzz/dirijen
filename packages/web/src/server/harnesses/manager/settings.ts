/**
 * Harness-manager settings update transaction.
 */
import type { AdapterToggleResponse, ManagedAdapterSnapshot } from '@dirijen/web-sdk';
import type { HttpError } from '@dirijen/web-sdk/server';
import type { AdapterHarnessManagerOptions } from './contracts.ts';
import { entryManifest } from './entry.ts';
import { adapterToggleResponse, toggleResult, validateHarnessSettings } from './envelope.ts';
import type { HarnessOperationCoordinator } from './operations.ts';
import { executeSerializedHarnessOperation } from './operations.ts';

import type { HarnessEntry } from './shared.ts';

export interface ManagerSettingsDeps {
  readonly operations: HarnessOperationCoordinator;
  readonly options: AdapterHarnessManagerOptions;
  readonly entryFor: (id: string) => HarnessEntry;
  readonly persist: (record: HarnessEntry['record']) => void;
  readonly snapshotOf: (entry: HarnessEntry) => Promise<ManagedAdapterSnapshot>;
  readonly instantiateAndSwap: (entry: HarnessEntry) => Promise<boolean>;
  readonly cancelHookError: (reason: string) => HttpError;
}

export function createManagerSettings(deps: ManagerSettingsDeps) {
  const { operations, options, entryFor, persist, snapshotOf, instantiateAndSwap, cancelHookError } = deps;

  const validateSettings = validateHarnessSettings;

  const updateSettings = async (
    id: string,
    settings: Record<string, unknown>,
  ): Promise<AdapterToggleResponse> => {
    entryFor(id);
    const after = await executeSerializedHarnessOperation(operations, {
      hooks: options.hooks,
      beforeHook: 'adapter.beforeUpdateSettings',
      afterHook: 'adapter.afterUpdateSettings',
      cancelError: cancelHookError,
      input: { adapterId: id, settings },
      async run(resolved) {
        const target = entryFor(resolved.adapterId);
        const validated = validateSettings(entryManifest(target), resolved.settings);
        const previousRecord = target.record;
        target.record = { ...target.record, settings: validated };
        if (target.record.enabled) {
          const swapped = await instantiateAndSwap(target);
          if (!swapped) {
            // Keep the running adapter and last known-good settings intact if reload fails.
            target.record = { ...previousRecord, lastError: target.record.lastError };
            persist(target.record);
            const snapshot = await snapshotOf(target);
            return toggleResult(snapshot);
          }
        }
        persist(target.record);
        const snapshot = await snapshotOf(target);
        return toggleResult(snapshot);
      },
    });
    return adapterToggleResponse(after);
  };

  return { validateSettings, updateSettings };
}
