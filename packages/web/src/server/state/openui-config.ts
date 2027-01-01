/**
 * Single owner for OpenUI configuration validation, normalization, and
 * SQLite `web_settings` row decoding.
 */

import type { OpenUiConfig } from '@dirijen/web-sdk';
import * as v from 'valibot';
import { type DecodeResult, decodeJsonRow, decodeRow } from './row-decode.ts';

export const OPENUI_CONFIG_SETTING_KEY = 'openui_config';
export const OPENUI_SKILL_NAME = 'dirijen-openui';
export const DEFAULT_OPENUI_CONFIG: OpenUiConfig = { enabled: false };

/** Canonical strict schema for HTTP `PUT /api/settings/openui` bodies. */
export const openUiConfigSchema = v.object({
  enabled: v.boolean(),
});

const openUiConfigRowSchema = v.object({
  value_json: v.string(),
});

export function normalizeOpenUiConfig(config: OpenUiConfig): OpenUiConfig {
  return { enabled: config.enabled === true };
}

export function sanitizeStoredOpenUiConfig(raw: unknown): OpenUiConfig {
  const parsed = v.safeParse(openUiConfigSchema, raw);
  return parsed.success ? { enabled: parsed.output.enabled } : { ...DEFAULT_OPENUI_CONFIG };
}

/** Decode a persisted `web_settings.value_json` payload with a typed result. */
export function decodeStoredOpenUiConfigJson(raw: string): DecodeResult<OpenUiConfig> {
  const decoded = decodeJsonRow(v.unknown(), raw);
  if (!decoded.ok) return decoded;
  return { ok: true, value: sanitizeStoredOpenUiConfig(decoded.value) };
}

/** Decode a persisted `web_settings` row into its JSON text field. */
export function decodeOpenUiConfigRow(raw: unknown): DecodeResult<string> {
  const decoded = decodeRow(openUiConfigRowSchema, raw);
  if (!decoded.ok) return decoded;
  return { ok: true, value: decoded.value.value_json };
}
