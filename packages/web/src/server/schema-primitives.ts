/**
 * Shared Valibot primitives and canonical vocabulary schemas for server-side
 * request validation and persisted-row decoding.
 */

import {
  AUTO_SETTLE_MODES,
  COST_TIERS,
  MAX_WORKSPACE_PANE_SESSIONS,
  WORKSPACE_MODES,
} from '@dirijen/web-sdk';
import * as v from 'valibot';

export const ON_NO_ANSWER_VALUES = ['deny', 'cancel', 'defer', 'allow_once'] as const;
export const RECALL_SCOPES = ['cwd', 'workspace', 'repo', 'all'] as const;
export const RECALL_VIEW_KINDS = ['full', 'brief', 'adaptive', 'transposed'] as const;

export const nonNulString = v.pipe(
  v.string(),
  v.check((value) => !value.includes('\0'), 'must not contain NUL bytes'),
);

export const trimmedNonEmptyString = v.pipe(
  v.string(),
  v.transform((value) => value.trim()),
  v.minLength(1),
);

export const nonBlankString = v.pipe(
  nonNulString,
  v.transform((value) => value.trim()),
  v.minLength(1),
);

export const positiveFiniteNumber = v.pipe(v.number(), v.finite(), v.gtValue(0));
export const nonNegativeFiniteNumber = v.pipe(v.number(), v.finite(), v.minValue(0));

export const onNoAnswerSchema = v.picklist(ON_NO_ANSWER_VALUES);
export const recallScopeSchema = v.picklist(RECALL_SCOPES);
export const recallViewSchema = v.picklist(RECALL_VIEW_KINDS);
export const costTierSchema = v.picklist(COST_TIERS);
export const workspaceModeSchema = v.picklist(WORKSPACE_MODES);
export const autoSettleSchema = v.picklist(AUTO_SETTLE_MODES);

/** Per-prompt/steer recall tuning override accepted inline on prompt bodies. */
export const recallTuningSchema = v.object({
  scope: v.optional(recallScopeSchema),
  maxSessions: v.optional(positiveFiniteNumber),
  maxTokens: v.optional(positiveFiniteNumber),
  redact: v.optional(v.boolean()),
});

/** Workspace/pane settings input contract shared by pane and legacy workspace routes. */
export const paneSettingsInputSchema = v.object({
  // Open string IDs allow plugin-registered layout templates to round-trip without schema edits.
  template: v.optional(trimmedNonEmptyString),
  slots: v.optional(v.pipe(v.array(v.nullable(v.string())), v.maxLength(MAX_WORKSPACE_PANE_SESSIONS))),
  sizes: v.optional(v.record(v.string(), v.number())),
  maximizedSessionId: v.optional(v.string()),
});
