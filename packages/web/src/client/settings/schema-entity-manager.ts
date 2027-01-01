import { describeError } from '@dirijen/web-sdk/client';
import { useToast } from '@dirijen/web-sdk/ui';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useLocalInstallController } from '../lib/use-local-install-controller.ts';
import { type SchemaSettingRow, useSchemaSettingsDrafts } from '../lib/use-schema-settings-drafts.ts';
import type { SchemaLike } from './schema-settings.ts';

/** A settings-backed entity row (a plugin or a managed harness). */
export interface SchemaEntityRow extends SchemaSettingRow {
  readonly id: string;
  readonly settingsSchema?: SchemaLike | null | undefined;
}

export interface SchemaEntityInstallConfig<TPreview> {
  readonly pathLabel: string;
  readonly onPreview: (source: string, overwrite: boolean) => Promise<TPreview>;
  /** Perform the install (and any host-specific flags); return the success toast. */
  readonly onInstall: (source: string, overwrite: boolean) => Promise<string>;
}

export interface SchemaEntityManagerConfig<TRow extends SchemaEntityRow, TPreview> {
  /** Fetch the authoritative rows; invoked by refresh and initial load. */
  readonly load: () => Promise<readonly TRow[]>;
  readonly onRowsLoaded?: ((rows: readonly TRow[]) => void) | undefined;
  /** Persist one entity's validated draft. */
  readonly save: (row: TRow, draft: Record<string, unknown>) => Promise<void>;
  /** Success toast after a save; omit for managers with no save toast. */
  readonly savedToast?: ((row: TRow) => string | undefined) | undefined;
  readonly install: SchemaEntityInstallConfig<TPreview>;
}

/**
 * Shared control-plane scaffold for schema-backed settings managers (plugins
 * and harnesses): list loading, stale-safe drafts, relocate/preview/install,
 * busy per-entity actions, validation-gated save, and saved/busy indicators.
 */
export function useSchemaEntityManager<TRow extends SchemaEntityRow, TPreview>(
  config: SchemaEntityManagerConfig<TRow, TPreview>,
) {
  const toast = useToast();
  const settings = useSchemaSettingsDrafts();
  const resetSettingsDrafts = settings.reset;
  const { load } = config;
  const onRowsLoadedRef = useRef(config.onRowsLoaded);
  onRowsLoadedRef.current = config.onRowsLoaded;
  const saveRef = useRef(config.save);
  saveRef.current = config.save;
  const savedToastRef = useRef(config.savedToast);
  savedToastRef.current = config.savedToast;

  const [rows, setRows] = useState<readonly TRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [savingSettingsId, setSavingSettingsId] = useState<string | null>(null);
  const [savedSettingsId, setSavedSettingsId] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const next = await load();
      setRows(next);
      resetSettingsDrafts(next);
      onRowsLoadedRef.current?.(next);
      setError(null);
    } catch (caught) {
      setError(describeError(caught));
    } finally {
      setLoading(false);
    }
  }, [load, resetSettingsDrafts]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const clearError = useCallback((): void => setError(null), []);
  // Install failures belong to the install dialog, not the page banner, so they
  // are kept apart from list/entity errors.
  const [installFailure, setInstallFailure] = useState<string | null>(null);
  const clearInstallFailure = useCallback((): void => setInstallFailure(null), []);

  const runEntityAction = useCallback(
    async (entityId: string, action: () => Promise<void>): Promise<void> => {
      setError(null);
      setBusyId(entityId);
      try {
        await action();
      } catch (caught) {
        setError(describeError(caught));
      } finally {
        setBusyId(null);
      }
    },
    [],
  );

  const setSettingValue = useCallback(
    (entityId: string, key: string, value: unknown): void => {
      setSavedSettingsId((prev) => (prev === entityId ? null : prev));
      settings.setValue(entityId, key, value);
    },
    [settings],
  );

  const markSettingTouched = settings.touch;

  const saveSettings = useCallback(
    async (row: TRow, onInvalidField?: (fieldId: string) => void): Promise<void> => {
      settings.markAttempted(row.id, true);
      const invalidKey = settings.firstInvalidKey(row.id, row.settingsSchema);
      if (invalidKey !== null) {
        onInvalidField?.(`${row.id}-setting-${invalidKey}`);
        return;
      }
      setSavingSettingsId(row.id);
      setSavedSettingsId(null);
      setError(null);
      try {
        await saveRef.current(row, settings.drafts[row.id] ?? {});
        await refresh();
        setSavedSettingsId(row.id);
        settings.markAttempted(row.id, false);
        const message = savedToastRef.current?.(row);
        if (message !== undefined && message !== '') toast.push(message, 'success');
      } catch (caught) {
        setError(describeError(caught));
      } finally {
        setSavingSettingsId(null);
      }
    },
    [refresh, settings, toast],
  );

  const installConfig = config.install;
  const installer = useLocalInstallController<TPreview>({
    pathLabel: installConfig.pathLabel,
    onClearError: () => {
      clearError();
      clearInstallFailure();
    },
    onError: setInstallFailure,
    onPreview: installConfig.onPreview,
    onInstall: async (source, overwrite) => {
      const message = await installConfig.onInstall(source, overwrite);
      await refresh();
      return message;
    },
    onSuccessToast: (message) => toast.push(message, 'success'),
  });

  return {
    rows,
    loading,
    error,
    busyId,
    draftSettings: settings.drafts,
    touchedSettings: settings.touched,
    attemptedSettings: settings.attempted,
    savingSettingsId,
    savedSettingsId,
    refresh,
    clearError,
    runEntityAction,
    setSettingValue,
    markSettingTouched,
    saveSettings,
    installPath: installer.installPath,
    installTouched: installer.installTouched,
    installError: installer.installError ?? installFailure,
    overwriteInstall: installer.overwriteInstall,
    preview: installer.preview,
    previewing: installer.previewing,
    installing: installer.installing,
    updateInstallPath: installer.updateInstallPath,
    setInstallTouched: installer.setInstallTouched,
    setOverwriteInstall: installer.setOverwriteInstall,
    setPreview: installer.setPreview,
    resetInstall: installer.reset,
    runInstall: installer.runInstall,
  };
}

export type SchemaEntityManager<TRow extends SchemaEntityRow, TPreview> = ReturnType<
  typeof useSchemaEntityManager<TRow, TPreview>
>;
