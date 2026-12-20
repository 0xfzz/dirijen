/**
 * Harness-manager settings update transaction.
 */
import type {
  AdapterToggleResponse,
  DirijenAdapterManifest,
  ManagedAdapterSnapshot,
  PluginSettingsSchema,
} from '@dirijen/web-sdk';
import { executeHookedOperation, HttpError, validatePluginSettings } from '@dirijen/web-sdk/server';
import type { AdapterHarnessManagerOptions } from './contracts.ts';
import type { HarnessEntry } from './shared.ts';

export interface ManagerSettingsDeps {
  readonly options: AdapterHarnessManagerOptions;
  readonly entryFor: (id: string) => HarnessEntry;
  readonly persist: (record: HarnessEntry['record']) => void;
  readonly snapshotOf: (entry: HarnessEntry) => Promise<ManagedAdapterSnapshot>;
  readonly instantiateAndSwap: (entry: HarnessEntry) => Promise<boolean>;
  readonly cancelHookError: (reason: string) => HttpError;
}

export function createManagerSettings(deps: ManagerSettingsDeps) {
  const { options, entryFor, persist, snapshotOf, instantiateAndSwap, cancelHookError } = deps;

  const validateSettings = (
    manifest: DirijenAdapterManifest | null,
    raw: Record<string, unknown> | undefined,
  ): Record<string, unknown> => {
    const schema: PluginSettingsSchema | null = manifest?.settingsSchema ?? null;
    const validated = validatePluginSettings(schema ?? undefined, raw ?? {});
    if (!validated.ok) throw new HttpError(400, 'INVALID_BODY', validated.problems.join('; '));
    return validated.value;
  };

  const updateSettings = async (
    id: string,
    settings: Record<string, unknown>,
  ): Promise<AdapterToggleResponse> => {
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
  };

  return { validateSettings, updateSettings };
}
