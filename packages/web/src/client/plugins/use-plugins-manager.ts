import type { PluginsApi } from '@dirijen/web-sdk/client';
import type { PluginInstallPreview, PluginSnapshot } from '@dirijen/web-sdk/contracts';
import { useCallback, useState } from 'react';
import { useSchemaEntityManager } from '../settings/schema-entity-manager.ts';
import { disposePluginClient, isBrowserSafeMode } from './bootstrap.ts';
import { movePluginOrder, safeModeToggleHref } from './plugin-order.ts';

/** Narrow plugin-control port actually used by the manager screen. */
export type PluginsManagerApi = Pick<
  PluginsApi,
  'list' | 'enable' | 'disable' | 'reorder' | 'saveSettings' | 'previewInstall' | 'install' | 'uninstall'
>;

/** What the install dialog shows once a directory was installed successfully. */
export interface PluginInstalledResult {
  readonly id: string;
  readonly displayName: string;
  readonly version: string;
  readonly capabilities: PluginInstallPreview['capabilities'];
  readonly requires: PluginInstallPreview['requires'];
  readonly path: string;
  readonly restartRequired: boolean;
}

/**
 * Coordinates plugin list loading, enable/disable, priority reordering,
 * uninstall, JSON-schema settings drafts/validation, and local plugin install.
 */
export function usePluginsManager(pluginsApi: PluginsManagerApi) {
  const [serverSafeMode, setServerSafeMode] = useState(false);
  const [restartRequired, setRestartRequired] = useState(false);
  const [installed, setInstalled] = useState<PluginInstalledResult | null>(null);
  const browserSafeMode = isBrowserSafeMode();

  const load = useCallback(async () => {
    const body = await pluginsApi.list();
    setServerSafeMode(body.safeMode === true);
    return body.plugins ?? [];
  }, [pluginsApi]);

  const save = useCallback(
    async (plugin: PluginSnapshot, draft: Record<string, unknown>): Promise<void> => {
      await pluginsApi.saveSettings(plugin.id, draft);
    },
    [pluginsApi],
  );

  const manager = useSchemaEntityManager<PluginSnapshot, PluginInstallPreview>({
    load,
    save,
    savedToast: (plugin) => `Saved ${plugin.displayName} settings.`,
    install: {
      pathLabel: 'Plugin directory path',
      onPreview: async (source, overwrite) => {
        const body = await pluginsApi.previewInstall({ path: source, overwrite });
        return body.plugin;
      },
      onInstall: async (source, overwrite) => {
        const body = await pluginsApi.install({ path: source, overwrite });
        if (body.restartRequired) setRestartRequired(true);
        const { id, displayName, version, capabilities, requires } = body.plugin;
        setInstalled({
          id,
          displayName,
          version,
          capabilities,
          requires,
          path: source,
          restartRequired: body.restartRequired,
        });
        return `Installed plugin from ${source}.`;
      },
    },
  });
  const { refresh, rows: plugins, runEntityAction } = manager;

  // Only a fresh path or a closed dialog discards the success state.
  const updateInstallPath = useCallback(
    (value: string): void => {
      setInstalled(null);
      manager.updateInstallPath(value);
    },
    [manager.updateInstallPath],
  );
  const resetInstall = useCallback((): void => {
    setInstalled(null);
    manager.resetInstall();
  }, [manager.resetInstall]);

  // Version of the installed plugin that the previewed directory would replace, if any.
  const existingVersion =
    manager.preview === null ? null : (plugins.find((p) => p.id === manager.preview?.id)?.version ?? null);

  const toggle = useCallback(
    async (plugin: PluginSnapshot, enabled: boolean): Promise<void> => {
      await runEntityAction(plugin.id, async () => {
        if (!enabled) disposePluginClient(plugin.id);
        const body = enabled ? await pluginsApi.enable(plugin.id) : await pluginsApi.disable(plugin.id);
        if (body.restartRequired) setRestartRequired(true);
        await refresh();
      });
    },
    [pluginsApi, refresh, runEntityAction],
  );

  const movePlugin = useCallback(
    async (index: number, delta: -1 | 1): Promise<void> => {
      const ordered = movePluginOrder(plugins, index, delta);
      if (ordered === null) return;
      const moved = ordered[index + delta];
      if (moved === undefined) return;
      await runEntityAction(moved.id, async () => {
        await pluginsApi.reorder(ordered.map((p) => p.id));
        await refresh();
      });
    },
    [plugins, pluginsApi, refresh, runEntityAction],
  );

  const uninstall = useCallback(
    async (plugin: PluginSnapshot): Promise<void> => {
      await runEntityAction(plugin.id, async () => {
        disposePluginClient(plugin.id);
        await pluginsApi.uninstall(plugin.id);
        await refresh();
      });
    },
    [pluginsApi, refresh, runEntityAction],
  );

  const toggleBrowserSafeMode = useCallback((): void => {
    window.location.assign(safeModeToggleHref(window.location.href, browserSafeMode));
  }, [browserSafeMode]);

  return {
    plugins,
    loading: manager.loading,
    serverSafeMode,
    browserSafeMode,
    restartRequired,
    error: manager.error,
    draftSettings: manager.draftSettings,
    touchedSettings: manager.touchedSettings,
    attemptedSettings: manager.attemptedSettings,
    savingSettingsId: manager.savingSettingsId,
    savedSettingsId: manager.savedSettingsId,
    busyId: manager.busyId,
    installPath: manager.installPath,
    installError: manager.installError,
    overwriteInstall: manager.overwriteInstall,
    preview: manager.preview,
    previewing: manager.previewing,
    installing: manager.installing,
    toggle,
    movePlugin,
    uninstall,
    refresh,
    saveSettings: manager.saveSettings,
    runInstall: manager.runInstall,
    resetInstall,
    installed,
    existingVersion,
    setSettingValue: manager.setSettingValue,
    markSettingTouched: manager.markSettingTouched,
    updateInstallPath,
    setInstallTouched: manager.setInstallTouched,
    setOverwriteInstall: manager.setOverwriteInstall,
    toggleBrowserSafeMode,
  };
}
