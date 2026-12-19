import { describeError, type PluginsApi } from '@dirijen/web-sdk/client';
import type { PluginInstallPreview, PluginSnapshot } from '@dirijen/web-sdk/contracts';
import { useToast } from '@dirijen/web-sdk/ui';
import { useCallback, useEffect, useState } from 'react';
import { useLocalInstallController } from '../lib/use-local-install-controller.ts';
import { useSchemaSettingsDrafts } from '../lib/use-schema-settings-drafts.ts';
import { disposePluginClient, isBrowserSafeMode } from './bootstrap.ts';

/**
 * Coordinates plugin list loading, enable/disable, priority reordering,
 * uninstall, JSON-schema settings drafts/validation, and local plugin install.
 */
export function usePluginsManager(pluginsApi: PluginsApi) {
  const toast = useToast();
  const [plugins, setPlugins] = useState<readonly PluginSnapshot[]>([]);
  const [loading, setLoading] = useState(true);
  const [serverSafeMode, setServerSafeMode] = useState(false);
  const [restartRequired, setRestartRequired] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Shared with the harness manager: one draft store, one validation, one gate.
  const settings = useSchemaSettingsDrafts();
  // Stable mutator: the hook object changes identity when drafts change, so an
  // effect depending on `settings` would loop (load -> reset -> new object -> load).
  const resetSettingsDrafts = settings.reset;
  const [savingSettingsId, setSavingSettingsId] = useState<string | null>(null);
  const [savedSettingsId, setSavedSettingsId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const browserSafeMode = isBrowserSafeMode();

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const body = await pluginsApi.list();
      const rows = body.plugins ?? [];
      setPlugins(rows);
      setServerSafeMode(body.safeMode === true);
      resetSettingsDrafts(rows);
      setError(null);
    } catch (err) {
      setError(describeError(err));
    } finally {
      setLoading(false);
    }
  }, [pluginsApi, resetSettingsDrafts]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const clearError = useCallback((): void => setError(null), []);
  const handleSuccessToast = useCallback((message: string): void => toast.push(message, 'success'), [toast]);
  const handlePreview = useCallback(
    async (source: string, overwrite: boolean): Promise<PluginInstallPreview> => {
      const body = await pluginsApi.previewInstall({ path: source, overwrite });
      return body.plugin;
    },
    [pluginsApi],
  );
  const handleInstall = useCallback(
    async (source: string, overwrite: boolean): Promise<string> => {
      const body = await pluginsApi.install({ path: source, overwrite });
      if (body.restartRequired) setRestartRequired(true);
      await refresh();
      return `Installed plugin from ${source}.`;
    },
    [pluginsApi, refresh],
  );

  const installer = useLocalInstallController<PluginInstallPreview>({
    pathLabel: 'Plugin directory path',
    onClearError: clearError,
    onError: setError,
    onPreview: handlePreview,
    onInstall: handleInstall,
    onSuccessToast: handleSuccessToast,
  });

  const toggle = useCallback(
    async (plugin: PluginSnapshot, enabled: boolean): Promise<void> => {
      setError(null);
      setBusyId(plugin.id);
      try {
        if (!enabled) disposePluginClient(plugin.id);
        const body = enabled ? await pluginsApi.enable(plugin.id) : await pluginsApi.disable(plugin.id);
        if (body.restartRequired) setRestartRequired(true);
        await refresh();
      } catch (err) {
        setError(describeError(err));
      } finally {
        setBusyId(null);
      }
    },
    [pluginsApi, refresh],
  );

  const movePlugin = useCallback(
    async (index: number, delta: -1 | 1): Promise<void> => {
      const nextIndex = index + delta;
      if (nextIndex < 0 || nextIndex >= plugins.length) return;
      const ordered = [...plugins];
      const [moved] = ordered.splice(index, 1);
      if (moved === undefined) return;
      ordered.splice(nextIndex, 0, moved);
      setError(null);
      setBusyId(moved.id);
      try {
        await pluginsApi.reorder(ordered.map((p) => p.id));
        await refresh();
      } catch (err) {
        setError(describeError(err));
      } finally {
        setBusyId(null);
      }
    },
    [plugins, pluginsApi, refresh],
  );

  const uninstall = useCallback(
    async (plugin: PluginSnapshot): Promise<void> => {
      setError(null);
      setBusyId(plugin.id);
      try {
        disposePluginClient(plugin.id);
        await pluginsApi.uninstall(plugin.id);
        await refresh();
      } catch (err) {
        setError(describeError(err));
      } finally {
        setBusyId(null);
      }
    },
    [pluginsApi, refresh],
  );

  const saveSettings = useCallback(
    async (plugin: PluginSnapshot, onInvalidField?: (fieldId: string) => void): Promise<void> => {
      settings.markAttempted(plugin.id, true);
      const invalidKey = settings.firstInvalidKey(plugin.id, plugin.settingsSchema);
      if (invalidKey !== null) {
        onInvalidField?.(`${plugin.id}-setting-${invalidKey}`);
        return;
      }
      const current = settings.drafts[plugin.id] ?? {};

      setSavingSettingsId(plugin.id);
      setSavedSettingsId(null);
      setError(null);
      try {
        await pluginsApi.saveSettings(plugin.id, current);
        await refresh();
        setSavedSettingsId(plugin.id);
        settings.markAttempted(plugin.id, false);
        toast.push(`Saved ${plugin.displayName} settings.`, 'success');
      } catch (err) {
        setError(describeError(err));
      } finally {
        setSavingSettingsId(null);
      }
    },
    [pluginsApi, refresh, settings, toast],
  );

  const setSettingValue = useCallback(
    (pluginId: string, key: string, value: unknown): void => {
      setSavedSettingsId((prev) => (prev === pluginId ? null : prev));
      settings.setValue(pluginId, key, value);
    },
    [settings],
  );

  const markSettingTouched = settings.touch;

  const toggleBrowserSafeMode = useCallback((): void => {
    const url = new URL(window.location.href);
    if (browserSafeMode) url.searchParams.delete('safeMode');
    else url.searchParams.set('safeMode', '1');
    window.location.assign(url.toString());
  }, [browserSafeMode]);

  return {
    plugins,
    loading,
    serverSafeMode,
    browserSafeMode,
    restartRequired,
    error,
    draftSettings: settings.drafts,
    touchedSettings: settings.touched,
    attemptedSettings: settings.attempted,
    savingSettingsId,
    savedSettingsId,
    busyId,
    installPath: installer.installPath,
    installError: installer.installError,
    overwriteInstall: installer.overwriteInstall,
    preview: installer.preview,
    previewing: installer.previewing,
    installing: installer.installing,
    toggle,
    movePlugin,
    uninstall,
    saveSettings,
    runInstall: installer.runInstall,
    resetInstall: installer.reset,
    setSettingValue,
    markSettingTouched,
    updateInstallPath: installer.updateInstallPath,
    setInstallTouched: installer.setInstallTouched,
    setOverwriteInstall: installer.setOverwriteInstall,
    toggleBrowserSafeMode,
  };
}
