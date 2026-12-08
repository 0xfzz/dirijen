import { describeError, type PluginsApi } from '@dirijen/web-sdk/client';
import type { PluginInstallPreview, PluginSnapshot } from '@dirijen/web-sdk/contracts';
import { useToast } from '@dirijen/web-sdk/ui';
import { useCallback, useEffect, useState } from 'react';
import { shouldShowFieldError, validateRequiredText, validateSchemaValue } from '../lib/form-validation.ts';
import { disposePluginClient, isBrowserSafeMode } from './bootstrap.ts';
import { schemaConstraintsFor, schemaEntriesOf } from './plugin-settings-schema.ts';

function normalizeSettings(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? { ...(value as Record<string, unknown>) }
    : {};
}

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
  const [draftSettings, setDraftSettings] = useState<Record<string, Record<string, unknown>>>({});
  const [touchedSettings, setTouchedSettings] = useState<Record<string, Record<string, boolean>>>({});
  const [attemptedSettings, setAttemptedSettings] = useState<Record<string, boolean>>({});
  const [savingSettingsId, setSavingSettingsId] = useState<string | null>(null);
  const [savedSettingsId, setSavedSettingsId] = useState<string | null>(null);

  const [installPath, setInstallPath] = useState('');
  const [installTouched, setInstallTouched] = useState(false);
  const [installAttempted, setInstallAttempted] = useState(false);
  const [overwriteInstall, setOverwriteInstall] = useState(false);
  const [preview, setPreview] = useState<PluginInstallPreview | null>(null);
  const [installing, setInstalling] = useState(false);

  const browserSafeMode = isBrowserSafeMode();

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const body = await pluginsApi.list();
      const rows = body.plugins ?? [];
      setPlugins(rows);
      setServerSafeMode(body.safeMode === true);
      setDraftSettings(Object.fromEntries(rows.map((row) => [row.id, normalizeSettings(row.settings)])));
      setError(null);
    } catch (err) {
      setError(describeError(err));
    } finally {
      setLoading(false);
    }
  }, [pluginsApi]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const toggle = useCallback(
    async (plugin: PluginSnapshot, enabled: boolean): Promise<void> => {
      setError(null);
      try {
        if (!enabled) disposePluginClient(plugin.id);
        const body = enabled ? await pluginsApi.enable(plugin.id) : await pluginsApi.disable(plugin.id);
        if (body.restartRequired) setRestartRequired(true);
        await refresh();
      } catch (err) {
        setError(describeError(err));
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
      try {
        await pluginsApi.reorder(ordered.map((p) => p.id));
        await refresh();
      } catch (err) {
        setError(describeError(err));
      }
    },
    [plugins, pluginsApi, refresh],
  );

  const uninstall = useCallback(
    async (plugin: PluginSnapshot): Promise<void> => {
      setError(null);
      try {
        disposePluginClient(plugin.id);
        await pluginsApi.uninstall(plugin.id);
        await refresh();
      } catch (err) {
        setError(describeError(err));
      }
    },
    [pluginsApi, refresh],
  );

  const saveSettings = useCallback(
    async (plugin: PluginSnapshot, onInvalidField?: (fieldId: string) => void): Promise<void> => {
      setAttemptedSettings((prev) => ({ ...prev, [plugin.id]: true }));
      const requiredKeys = new Set(plugin.settingsSchema?.required ?? []);
      const current = draftSettings[plugin.id] ?? {};

      for (const [key, prop] of schemaEntriesOf(plugin)) {
        const value = current[key] ?? prop.default;
        const fieldError = validateSchemaValue(schemaConstraintsFor(prop, requiredKeys.has(key)), value);
        if (fieldError !== null) {
          onInvalidField?.(`${plugin.id}-setting-${key}`);
          return;
        }
      }

      setSavingSettingsId(plugin.id);
      setSavedSettingsId(null);
      setError(null);
      try {
        await pluginsApi.saveSettings(plugin.id, current);
        await refresh();
        setSavedSettingsId(plugin.id);
        setAttemptedSettings((prev) => ({ ...prev, [plugin.id]: false }));
        toast.push(`Saved ${plugin.displayName} settings.`, 'success');
      } catch (err) {
        setError(describeError(err));
      } finally {
        setSavingSettingsId(null);
      }
    },
    [draftSettings, pluginsApi, refresh, toast],
  );

  const rawInstallError = validateRequiredText(installPath, 'Plugin directory path');
  const installError = shouldShowFieldError(installTouched, installAttempted, rawInstallError);

  const runInstall = useCallback(
    async (previewOnly: boolean, onMissingPath?: () => void): Promise<void> => {
      setInstallAttempted(true);
      const trimmed = installPath.trim();
      if (trimmed === '') {
        onMissingPath?.();
        return;
      }
      setInstalling(true);
      setError(null);
      try {
        if (previewOnly) {
          const body = await pluginsApi.previewInstall({ path: trimmed, overwrite: overwriteInstall });
          setPreview(body.plugin);
        } else {
          const body = await pluginsApi.install({ path: trimmed, overwrite: overwriteInstall });
          setPreview(null);
          setInstallPath('');
          setInstallTouched(false);
          setInstallAttempted(false);
          if (body.restartRequired) setRestartRequired(true);
          await refresh();
          toast.push(`Installed plugin from ${trimmed}.`, 'success');
        }
      } catch (err) {
        setError(describeError(err));
      } finally {
        setInstalling(false);
      }
    },
    [installPath, overwriteInstall, pluginsApi, refresh, toast],
  );

  const setSettingValue = useCallback((pluginId: string, key: string, value: unknown): void => {
    setSavedSettingsId((prev) => (prev === pluginId ? null : prev));
    setDraftSettings((prev) => ({
      ...prev,
      [pluginId]: { ...(prev[pluginId] ?? {}), [key]: value },
    }));
  }, []);

  const markSettingTouched = useCallback((pluginId: string, key: string): void => {
    setTouchedSettings((prev) => ({
      ...prev,
      [pluginId]: { ...(prev[pluginId] ?? {}), [key]: true },
    }));
  }, []);

  const updateInstallPath = useCallback((value: string): void => {
    setInstallPath(value);
    setPreview(null);
  }, []);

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
    draftSettings,
    touchedSettings,
    attemptedSettings,
    savingSettingsId,
    savedSettingsId,
    installPath,
    installError,
    overwriteInstall,
    preview,
    installing,
    toggle,
    movePlugin,
    uninstall,
    saveSettings,
    runInstall,
    setSettingValue,
    markSettingTouched,
    updateInstallPath,
    setInstallTouched,
    setOverwriteInstall,
    toggleBrowserSafeMode,
  };
}
