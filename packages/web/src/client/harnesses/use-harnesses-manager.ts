import { type AdapterApi, describeError } from '@dirijen/web-sdk/client';
import type { AdapterInstallPreview, ManagedAdapterSnapshot } from '@dirijen/web-sdk/contracts';
import { useToast } from '@dirijen/web-sdk/ui';
import { useCallback, useEffect, useState } from 'react';
import { useAdapterMetaRegistry } from '../lib/harness-meta.tsx';
import { useLocalInstallController } from '../lib/use-local-install-controller.ts';
import { useSchemaSettingsDrafts } from '../lib/use-schema-settings-drafts.ts';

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
  const [harnesses, setHarnesses] = useState<readonly ManagedAdapterSnapshot[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  // Shared draft/validation store with usePluginsManager.
  const settings = useSchemaSettingsDrafts();
  // Stable mutator; see the plugin manager: `settings` identity changes on reset.
  const resetSettingsDrafts = settings.reset;
  const [savingSettingsId, setSavingSettingsId] = useState<string | null>(null);
  const [savedSettingsId, setSavedSettingsId] = useState<string | null>(null);

  const refresh = useCallback(async (): Promise<void> => {
    setLoading(true);
    try {
      const body = await adaptersApi.managedAdapters();
      const rows = body.adapters ?? [];
      setHarnesses(rows);
      resetSettingsDrafts(rows);
      metaRegistry.hydrate(
        rows.map((row) => ({
          id: row.id,
          label: row.displayName,
          iconUrls: row.iconUrls ?? row.adapterInfo?.iconUrls ?? null,
        })),
      );
      setError(null);
    } catch (caught) {
      setError(describeError(caught));
    } finally {
      setLoading(false);
    }
  }, [adaptersApi, metaRegistry, resetSettingsDrafts]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const clearError = useCallback((): void => setError(null), []);
  const handleSuccessToast = useCallback((message: string): void => toast.push(message, 'success'), [toast]);
  const handlePreview = useCallback(
    (source: string, overwrite: boolean) => adaptersApi.previewAdapter({ source, overwrite }),
    [adaptersApi],
  );
  const handleInstall = useCallback(
    async (source: string, overwrite: boolean): Promise<string> => {
      const installed = await adaptersApi.installAdapter({ source, overwrite });
      await refresh();
      return `Installed ${installed.adapter.displayName}.`;
    },
    [adaptersApi, refresh],
  );

  const installer = useLocalInstallController<AdapterInstallPreview>({
    pathLabel: 'Harness directory or package',
    onClearError: clearError,
    onError: setError,
    onPreview: handlePreview,
    onInstall: handleInstall,
    onSuccessToast: handleSuccessToast,
  });

  const toggle = useCallback(
    async (harness: ManagedAdapterSnapshot, enabled: boolean): Promise<void> => {
      setBusyId(harness.id);
      try {
        if (enabled) await adaptersApi.enableAdapter(harness.id);
        else await adaptersApi.disableAdapter(harness.id);
        await refresh();
      } catch (caught) {
        setError(describeError(caught));
      } finally {
        setBusyId(null);
      }
    },
    [adaptersApi, refresh],
  );

  const reload = useCallback(
    async (harness: ManagedAdapterSnapshot): Promise<void> => {
      setBusyId(harness.id);
      try {
        await adaptersApi.reloadAdapter(harness.id);
        await refresh();
        toast.push(`Reloaded ${harness.displayName}.`, 'success');
      } catch (caught) {
        setError(describeError(caught));
      } finally {
        setBusyId(null);
      }
    },
    [adaptersApi, refresh, toast],
  );

  const probe = useCallback(
    async (harness: ManagedAdapterSnapshot): Promise<void> => {
      setBusyId(harness.id);
      try {
        await adaptersApi.probeAdapter(harness.id);
        await refresh();
      } catch (caught) {
        setError(describeError(caught));
      } finally {
        setBusyId(null);
      }
    },
    [adaptersApi, refresh],
  );

  const setSetting = useCallback(
    (harnessId: string, key: string, value: unknown): void => {
      settings.setValue(harnessId, key, value);
      setSavedSettingsId(null);
    },
    [settings],
  );

  const markSettingTouched = settings.touch;

  const saveSettings = useCallback(
    async (harness: ManagedAdapterSnapshot, onInvalidField?: (fieldId: string) => void): Promise<void> => {
      settings.markAttempted(harness.id, true);
      // Refuse client-side first and focus the exact invalid field before PATCH.
      const invalidKey = settings.firstInvalidKey(harness.id, harness.settingsSchema);
      if (invalidKey !== null) {
        onInvalidField?.(`${harness.id}-setting-${invalidKey}`);
        return;
      }
      setSavingSettingsId(harness.id);
      setError(null);
      try {
        await adaptersApi.updateAdapterSettings(harness.id, settings.drafts[harness.id] ?? {});
        setSavedSettingsId(harness.id);
        settings.markAttempted(harness.id, false);
        await refresh();
      } catch (caught) {
        setError(describeError(caught));
      } finally {
        setSavingSettingsId(null);
      }
    },
    [adaptersApi, refresh, settings],
  );

  const uninstall = useCallback(
    async (harness: ManagedAdapterSnapshot): Promise<void> => {
      setBusyId(harness.id);
      try {
        await adaptersApi.uninstallAdapter(harness.id);
        metaRegistry.remove(harness.id);
        await refresh();
      } catch (caught) {
        setError(describeError(caught));
      } finally {
        setBusyId(null);
      }
    },
    [adaptersApi, metaRegistry, refresh],
  );

  return {
    harnesses,
    loading,
    error,
    busyId,
    draftSettings: settings.drafts,
    touchedSettings: settings.touched,
    attemptedSettings: settings.attempted,
    savingSettingsId,
    savedSettingsId,
    installPath: installer.installPath,
    installTouched: installer.installTouched,
    installError: installer.installError,
    overwriteInstall: installer.overwriteInstall,
    preview: installer.preview,
    previewing: installer.previewing,
    installing: installer.installing,
    refresh,
    toggle,
    reload,
    probe,
    setSetting,
    markSettingTouched,
    saveSettings,
    uninstall,
    runInstall: installer.runInstall,
    updateInstallPath: installer.updateInstallPath,
    setInstallPath: installer.updateInstallPath,
    setInstallTouched: installer.setInstallTouched,
    setOverwriteInstall: installer.setOverwriteInstall,
    setPreview: installer.setPreview,
  };
}

export type HarnessesManager = ReturnType<typeof useHarnessesManager>;
