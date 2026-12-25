import type { AdapterApi } from '@dirijen/web-sdk/client';
import type { AdapterInstallPreview, ManagedAdapterSnapshot } from '@dirijen/web-sdk/contracts';
import { useToast } from '@dirijen/web-sdk/ui';
import { useCallback } from 'react';
import { useAdapterMetaRegistry } from '../lib/harness-meta.tsx';
import { useSchemaEntityManager } from '../settings/schema-entity-manager.ts';

/**
 * The harness control plane, as the client sees it.
 *
 * Everything here is a plain request/response over `/api/adapters/*`; the server
 * performs discovery, loading, probing, and hot (de)registration. The client owns
 * only drafts and transient UI state, so a harness installed here behaves exactly
 * like a configured CLI/workspace harness.
 */
export function useHarnessesManager(adaptersApi: AdapterApi) {
  const toast = useToast();
  const metaRegistry = useAdapterMetaRegistry();

  const load = useCallback(async () => {
    const body = await adaptersApi.managedAdapters();
    return body.adapters ?? [];
  }, [adaptersApi]);

  const onRowsLoaded = (rows: readonly ManagedAdapterSnapshot[]): void => {
    metaRegistry.hydrate(
      rows.map((row) => ({
        id: row.id,
        label: row.displayName,
        iconUrls: row.iconUrls ?? row.adapterInfo?.iconUrls ?? null,
      })),
    );
  };

  const save = useCallback(
    async (harness: ManagedAdapterSnapshot, draft: Record<string, unknown>): Promise<void> => {
      await adaptersApi.updateAdapterSettings(harness.id, draft);
    },
    [adaptersApi],
  );

  const manager = useSchemaEntityManager<ManagedAdapterSnapshot, AdapterInstallPreview>({
    load,
    onRowsLoaded,
    save,
    install: {
      pathLabel: 'Harness directory or package',
      onPreview: (source, overwrite) => adaptersApi.previewAdapter({ source, overwrite }),
      onInstall: async (source, overwrite) => {
        const installed = await adaptersApi.installAdapter({ source, overwrite });
        return `Installed ${installed.adapter.displayName}.`;
      },
    },
  });
  const { refresh, rows: harnesses, runEntityAction, setSettingValue } = manager;

  const toggle = useCallback(
    async (harness: ManagedAdapterSnapshot, enabled: boolean): Promise<void> => {
      await runEntityAction(harness.id, async () => {
        if (enabled) await adaptersApi.enableAdapter(harness.id);
        else await adaptersApi.disableAdapter(harness.id);
        await refresh();
      });
    },
    [adaptersApi, refresh, runEntityAction],
  );

  const reload = useCallback(
    async (harness: ManagedAdapterSnapshot): Promise<void> => {
      await runEntityAction(harness.id, async () => {
        await adaptersApi.reloadAdapter(harness.id);
        await refresh();
        toast.push(`Reloaded ${harness.displayName}.`, 'success');
      });
    },
    [adaptersApi, refresh, runEntityAction, toast],
  );

  const probe = useCallback(
    async (harness: ManagedAdapterSnapshot): Promise<void> => {
      await runEntityAction(harness.id, async () => {
        await adaptersApi.probeAdapter(harness.id);
        await refresh();
      });
    },
    [adaptersApi, refresh, runEntityAction],
  );

  const uninstall = useCallback(
    async (harness: ManagedAdapterSnapshot): Promise<void> => {
      await runEntityAction(harness.id, async () => {
        await adaptersApi.uninstallAdapter(harness.id);
        metaRegistry.remove(harness.id);
        await refresh();
      });
    },
    [adaptersApi, metaRegistry, refresh, runEntityAction],
  );

  return {
    harnesses,
    loading: manager.loading,
    error: manager.error,
    busyId: manager.busyId,
    draftSettings: manager.draftSettings,
    touchedSettings: manager.touchedSettings,
    attemptedSettings: manager.attemptedSettings,
    savingSettingsId: manager.savingSettingsId,
    savedSettingsId: manager.savedSettingsId,
    installPath: manager.installPath,
    installTouched: manager.installTouched,
    installError: manager.installError,
    overwriteInstall: manager.overwriteInstall,
    preview: manager.preview,
    previewing: manager.previewing,
    installing: manager.installing,
    refresh,
    toggle,
    reload,
    probe,
    setSetting: setSettingValue,
    markSettingTouched: manager.markSettingTouched,
    saveSettings: manager.saveSettings,
    uninstall,
    runInstall: manager.runInstall,
    updateInstallPath: manager.updateInstallPath,
    setInstallPath: manager.updateInstallPath,
    setInstallTouched: manager.setInstallTouched,
    setOverwriteInstall: manager.setOverwriteInstall,
    setPreview: manager.setPreview,
  };
}

export type HarnessesManager = ReturnType<typeof useHarnessesManager>;
