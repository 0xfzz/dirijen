import { type SchemaFieldConstraints, schemaConstraintsFor } from '@dirijen/web-sdk/ui';
import { useCallback, useMemo, useState } from 'react';
import { type SchemaLike, schemaEntriesFrom } from '../plugins/plugin-settings-schema.ts';
import { shouldShowFieldError, validateSchemaValue } from './form-validation.ts';

export interface SchemaSettingRow {
  readonly id: string;
  readonly settings?: unknown;
}

function normalizeSettings(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? { ...(value as Record<string, unknown>) }
    : {};
}

/**
 * One owner of JSON-schema settings drafts, shared by the harness and plugin
 * managers.
 *
 * Both surfaces render the same `<SchemaSettingsForm />`, so the validation that
 * gates "Save" must be the same code too. Copying the manager hook for harnesses
 * is what silently dropped `validateSchemaValue` and let an invalid draft reach
 * `PATCH /api/adapters/:id/settings`.
 */
export function useSchemaSettingsDrafts() {
  const [drafts, setDrafts] = useState<Record<string, Record<string, unknown>>>({});
  const [touched, setTouched] = useState<Record<string, Record<string, boolean>>>({});
  const [attempted, setAttempted] = useState<Record<string, boolean>>({});

  /** Re-seed every draft from the server's authoritative settings. */
  const reset = useCallback((rows: readonly SchemaSettingRow[]): void => {
    setDrafts(Object.fromEntries(rows.map((row) => [row.id, normalizeSettings(row.settings)])));
  }, []);

  const setValue = useCallback((ownerId: string, key: string, value: unknown): void => {
    setDrafts((prev) => ({ ...prev, [ownerId]: { ...(prev[ownerId] ?? {}), [key]: value } }));
  }, []);

  const touch = useCallback((ownerId: string, key: string): void => {
    setTouched((prev) => ({ ...prev, [ownerId]: { ...(prev[ownerId] ?? {}), [key]: true } }));
  }, []);

  const markAttempted = useCallback((ownerId: string, value: boolean): void => {
    setAttempted((prev) => ({ ...prev, [ownerId]: value }));
  }, []);

  /** Field errors for one owner: touched, or a save has been attempted. */
  const fieldErrors = useCallback(
    (ownerId: string, schema: SchemaLike | null | undefined): Record<string, string | null> => {
      const requiredKeys = new Set(schema?.required ?? []);
      const current = drafts[ownerId] ?? {};
      const ownerTouched = touched[ownerId] ?? {};
      const ownerAttempted = attempted[ownerId] === true;
      const errors: Record<string, string | null> = {};
      for (const [key, prop] of schemaEntriesFrom(schema)) {
        const value = current[key] ?? prop.default;
        const constraints: SchemaFieldConstraints = schemaConstraintsFor(prop, requiredKeys.has(key));
        const error = validateSchemaValue(constraints, value);
        errors[key] = shouldShowFieldError(ownerTouched[key] ?? false, ownerAttempted, error);
      }
      return errors;
    },
    [attempted, drafts, touched],
  );

  /**
   * Validate a draft before it is sent. Returns the first invalid key, or `null`
   * when the draft is safe to persist.
   */
  const firstInvalidKey = useCallback(
    (ownerId: string, schema: SchemaLike | null | undefined): string | null => {
      const requiredKeys = new Set(schema?.required ?? []);
      const current = drafts[ownerId] ?? {};
      for (const [key, prop] of schemaEntriesFrom(schema)) {
        const value = current[key] ?? prop.default;
        const error = validateSchemaValue(schemaConstraintsFor(prop, requiredKeys.has(key)), value);
        if (error !== null) return key;
      }
      return null;
    },
    [drafts],
  );

  return useMemo(
    () => ({
      drafts,
      touched,
      attempted,
      reset,
      setValue,
      touch,
      markAttempted,
      fieldErrors,
      firstInvalidKey,
    }),
    [drafts, touched, attempted, reset, setValue, touch, markAttempted, fieldErrors, firstInvalidKey],
  );
}

export type SchemaSettingsDrafts = ReturnType<typeof useSchemaSettingsDrafts>;
