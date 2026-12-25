/**
 * Single owner for recall configuration validation, normalization, and
 * sidecar/SQLite payload decoding.
 *
 * The same schema validates HTTP `PUT /api/recall/config` bodies, tolerant
 * stored sidecar/DB values, and per-prompt recall overrides.
 */

import type { RecallConfig } from '@dirijen/protocol';
import * as v from 'valibot';
import { nonNegativeFiniteNumber, positiveFiniteNumber, recallScopeSchema } from '../schema-primitives.ts';
import { type DecodeResult, decodeJsonRow, decodeRow } from './row-decode.ts';

export const RECALL_CONFIG_SETTING_KEY = 'recall_config';
export const RECALL_CONFIG_FILE_NAME = 'recall-config.json';

const recallConfigIncludeSchema = v.object({
  adapterIds: v.optional(v.array(v.string())),
  sessionIds: v.optional(v.array(v.string())),
});

const recallConfigExcludeSchema = v.object({
  sessionIds: v.optional(v.array(v.string())),
});

/** Canonical strict schema for HTTP input and persisted values. */
export const recallConfigSchema = v.object({
  scope: v.optional(recallScopeSchema),
  maxSessions: v.optional(positiveFiniteNumber),
  maxTokens: v.optional(positiveFiniteNumber),
  minScore: v.optional(nonNegativeFiniteNumber),
  timeoutMs: v.optional(positiveFiniteNumber),
  redact: v.optional(v.boolean()),
  include: v.optional(recallConfigIncludeSchema),
  exclude: v.optional(recallConfigExcludeSchema),
});

const recallConfigRowSchema = v.object({
  value_json: v.string(),
});

export interface RecallConfigInput {
  readonly scope?: RecallConfig['scope'] | undefined;
  readonly maxSessions?: number | undefined;
  readonly maxTokens?: number | undefined;
  readonly minScore?: number | undefined;
  readonly timeoutMs?: number | undefined;
  readonly redact?: boolean | undefined;
  readonly include?:
    | {
        readonly adapterIds?: readonly string[] | undefined;
        readonly sessionIds?: readonly string[] | undefined;
      }
    | undefined;
  readonly exclude?: { readonly sessionIds?: readonly string[] | undefined } | undefined;
}

/** Build a clean typed config with only defined fields (no undefined-valued keys). */
export function compactRecallConfig(config: RecallConfigInput): RecallConfig {
  const out: RecallConfig = {};
  if (config.scope !== undefined) out.scope = config.scope;
  if (config.maxSessions !== undefined) out.maxSessions = config.maxSessions;
  if (config.maxTokens !== undefined) out.maxTokens = config.maxTokens;
  if (config.minScore !== undefined) out.minScore = config.minScore;
  if (config.timeoutMs !== undefined) out.timeoutMs = config.timeoutMs;
  if (config.redact !== undefined) out.redact = config.redact;
  if (config.include !== undefined) {
    const include: NonNullable<RecallConfig['include']> = {};
    if (config.include.adapterIds !== undefined) include.adapterIds = [...config.include.adapterIds];
    if (config.include.sessionIds !== undefined) include.sessionIds = [...config.include.sessionIds];
    out.include = include;
  }
  if (config.exclude !== undefined) {
    const exclude: NonNullable<RecallConfig['exclude']> = {};
    if (config.exclude.sessionIds !== undefined) exclude.sessionIds = [...config.exclude.sessionIds];
    out.exclude = exclude;
  }
  return out;
}

/** Tolerant load-side sanitizer preserving pre-SQLite sidecar semantics. */
export function sanitizeStoredRecallConfig(raw: unknown): RecallConfig {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return {};
  const record = raw as Record<string, unknown>;
  const config: RecallConfig = {};

  const scope = v.safeParse(recallScopeSchema, record['scope']);
  if (scope.success) config.scope = scope.output;

  const maxSessions = record['maxSessions'];
  if (typeof maxSessions === 'number' && Number.isFinite(maxSessions)) {
    config.maxSessions = Math.max(1, Math.floor(maxSessions));
  }

  const maxTokens = record['maxTokens'];
  if (typeof maxTokens === 'number' && Number.isFinite(maxTokens)) {
    config.maxTokens = Math.max(120, Math.floor(maxTokens));
  }

  const minScore = v.safeParse(nonNegativeFiniteNumber, record['minScore']);
  if (minScore.success) config.minScore = minScore.output;

  const timeoutMs = v.safeParse(positiveFiniteNumber, record['timeoutMs']);
  if (timeoutMs.success) config.timeoutMs = timeoutMs.output;

  const redact = v.safeParse(v.boolean(), record['redact']);
  if (redact.success) config.redact = redact.output;

  const include = v.safeParse(recallConfigIncludeSchema, record['include']);
  if (include.success) {
    const compacted = compactRecallConfig({ include: include.output }).include;
    if (compacted !== undefined) config.include = compacted;
  }

  const exclude = v.safeParse(recallConfigExcludeSchema, record['exclude']);
  if (exclude.success) {
    const compacted = compactRecallConfig({ exclude: exclude.output }).exclude;
    if (compacted !== undefined) config.exclude = compacted;
  }

  return config;
}

/** Normalize a user-supplied config: clamp `maxSessions` 1..10 and `maxTokens` ≥120. */
export function normalizeRecallConfig(config: RecallConfig): RecallConfig {
  const out: RecallConfig = {};

  const scope = v.safeParse(recallScopeSchema, config.scope);
  if (scope.success) out.scope = scope.output;
  if (typeof config.maxSessions === 'number' && Number.isFinite(config.maxSessions)) {
    out.maxSessions = Math.max(1, Math.min(10, Math.floor(config.maxSessions)));
  }
  if (typeof config.maxTokens === 'number' && Number.isFinite(config.maxTokens)) {
    out.maxTokens = Math.max(120, Math.floor(config.maxTokens));
  }
  const minScore = v.safeParse(nonNegativeFiniteNumber, config.minScore);
  if (minScore.success) out.minScore = minScore.output;
  const timeoutMs = v.safeParse(positiveFiniteNumber, config.timeoutMs);
  if (timeoutMs.success) out.timeoutMs = timeoutMs.output;
  const redact = v.safeParse(v.boolean(), config.redact);
  if (redact.success) out.redact = redact.output;
  const include = v.safeParse(recallConfigIncludeSchema, config.include);
  if (include.success) {
    const compacted = compactRecallConfig({ include: include.output }).include;
    if (compacted !== undefined) out.include = compacted;
  }
  const exclude = v.safeParse(recallConfigExcludeSchema, config.exclude);
  if (exclude.success) {
    const compacted = compactRecallConfig({ exclude: exclude.output }).exclude;
    if (compacted !== undefined) out.exclude = compacted;
  }

  return out;
}

/**
 * Tolerant extraction of an inline per-prompt/steer recall override. Non-object
 * values yield `undefined`; valid fields are kept and invalid fields ignored.
 */
export function recallTuningFromUnknown(raw: unknown): RecallConfig | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined;
  const record = raw as Record<string, unknown>;
  const config: RecallConfig = {};
  const scope = v.safeParse(recallScopeSchema, record['scope']);
  if (scope.success) config.scope = scope.output;
  const maxSessions = v.safeParse(positiveFiniteNumber, record['maxSessions']);
  if (maxSessions.success) config.maxSessions = maxSessions.output;
  const maxTokens = v.safeParse(positiveFiniteNumber, record['maxTokens']);
  if (maxTokens.success) config.maxTokens = maxTokens.output;
  const redact = v.safeParse(v.boolean(), record['redact']);
  if (redact.success) config.redact = redact.output;
  return config;
}

/** Decode a persisted `web_settings.value_json` payload with a typed result. */
export function decodeStoredRecallConfigJson(raw: string): DecodeResult<RecallConfig> {
  const decoded = decodeJsonRow(v.unknown(), raw);
  if (!decoded.ok) return decoded;
  return { ok: true, value: sanitizeStoredRecallConfig(decoded.value) };
}

/** Decode a persisted `web_settings` row into its JSON text field. */
export function decodeRecallConfigRow(raw: unknown): DecodeResult<string> {
  const decoded = decodeRow(recallConfigRowSchema, raw);
  if (!decoded.ok) return decoded;
  return { ok: true, value: decoded.value.value_json };
}
