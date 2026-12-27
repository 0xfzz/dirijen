import type { PromptReference } from '@dirijen/web-sdk';
import * as v from 'valibot';
import {
  nonBlankString,
  nonNulString,
  onNoAnswerSchema,
  positiveFiniteNumber,
  recallScopeSchema,
  recallTuningSchema,
  recallViewSchema,
  trimmedNonEmptyString,
} from '../schema-primitives.ts';
import { recallConfigSchema } from '../state/recall-config.ts';

export {
  parseBoolQuery,
  parseBoolQueryDefault,
  parseOptionalBoolQuery,
} from '../query.ts';
export { nonBlankString, nonNulString, onNoAnswerSchema } from '../schema-primitives.ts';
export { recallConfigSchema };

export const createSessionSchema = v.object({
  adapterId: trimmedNonEmptyString,
  cwd: nonBlankString,
  model: v.optional(v.string()),
  permissionMode: v.optional(v.string()),
  effort: v.optional(v.string()),
  title: v.optional(v.string()),
  workspaceId: nonBlankString,
  onNoAnswer: v.optional(onNoAnswerSchema),
});

export const resumeLatestSchema = v.object({
  adapterId: v.optional(v.string()),
  archived: v.optional(v.boolean()),
});

export const resumeNativeSchema = v.object({
  adapterId: trimmedNonEmptyString,
  nativeId: trimmedNonEmptyString,
  cwd: nonBlankString,
  title: v.optional(v.string()),
  workspaceId: nonBlankString,
  model: v.optional(v.string()),
  permissionMode: v.optional(v.string()),
  effort: v.optional(v.string()),
});

export const setModelSchema = v.object({
  model: v.nullable(v.string()),
});

export const setModeSchema = v.object({
  permissionMode: v.nullable(v.string()),
});

export const setEffortSchema = v.object({
  effort: v.nullable(v.string()),
});

export const setConfigSchema = v.object({
  optionId: trimmedNonEmptyString,
  value: v.union([v.string(), v.boolean()]),
});

export const forkSchema = v.object({
  title: v.optional(v.string()),
  model: v.optional(v.string()),
  permissionMode: v.optional(v.string()),
  effort: v.optional(v.string()),
  onNoAnswer: v.optional(onNoAnswerSchema),
});

export const rollbackSchema = v.object({
  turnId: v.pipe(v.string(), v.minLength(1)),
});

export const renameSchema = v.object({
  title: nonBlankString,
});

export const archiveSchema = v.object({
  archived: v.optional(v.boolean()),
});

export const setWorkspaceSchema = v.object({
  workspaceId: nonBlankString,
});

const draftPromptReferenceSchema = v.looseObject({
  id: v.string(),
  kind: v.pipe(
    v.string(),
    v.check((value) => value.trim() !== '', 'kind must be a non-empty string'),
  ),
  name: v.string(),
  detail: v.string(),
  token: v.string(),
  path: v.string(),
  serialized: v.string(),
  range: v.optional(
    v.looseObject({
      start: v.number(),
      end: v.number(),
    }),
  ),
});

/** Keep valid persisted draft references, dropping malformed/unknown records. */
export function parseDraftReferences(raw: readonly Record<string, unknown>[]): PromptReference[] {
  const references: PromptReference[] = [];
  for (const item of raw) {
    const parsed = v.safeParse(draftPromptReferenceSchema, item);
    if (parsed.success) references.push(parsed.output);
  }
  return references;
}

export const updateDraftSchema = v.object({
  text: nonNulString,
  references: v.optional(v.array(v.record(v.string(), v.unknown()))),
});

export const promptHistoryQuerySchema = v.object({
  sessionId: v.optional(v.string()),
  workspaceId: v.optional(v.string()),
  q: v.optional(v.string()),
  limit: v.optional(v.string()),
});

export const shellSchema = v.object({
  command: v.pipe(v.string(), v.minLength(1)),
});

export const steerSchema = v.object({
  text: v.pipe(
    nonNulString,
    v.check((s) => s.trim().length > 0, 'text cannot be empty'),
  ),
  clientRequestId: v.optional(v.pipe(nonNulString, v.maxLength(128))),
  references: v.optional(v.array(v.record(v.string(), v.unknown()))),
  recall: v.optional(recallTuningSchema),
});

const attachmentInputSchema = v.object({
  id: v.optional(v.string()),
  uri: v.optional(v.string()),
  name: v.optional(v.string()),
  mediaType: v.optional(v.string()),
});

export const promptSchema = v.object({
  text: v.optional(nonNulString),
  interactive: v.optional(v.boolean()),
  timeoutMs: v.optional(v.pipe(v.number(), v.finite(), v.gtValue(0))),
  effort: v.optional(v.string()),
  onBusy: v.optional(v.picklist(['reject', 'queue', 'steer'])),
  // Opaque correlation id echoed on prompt.submitted/steer.sent for optimistic
  // reconciliation; bounded so a client cannot smuggle unbounded payload here.
  clientRequestId: v.optional(v.pipe(nonNulString, v.maxLength(128))),
  attachments: v.optional(v.array(attachmentInputSchema)),
  // Composer references (files, selections, git diffs, sessions). Records, not
  // a closed schema: plugin-registered reference kinds must keep flowing.
  references: v.optional(v.array(v.record(v.string(), v.unknown()))),
  // Optional per-prompt recall tuning.
  recall: v.optional(recallTuningSchema),
});

export const listSessionsQuerySchema = v.object({
  adapterId: v.optional(v.string()),
  workspaceId: v.optional(v.string()),
  state: v.optional(v.string()),
  needingAttention: v.optional(v.string()),
  archived: v.optional(v.string()),
});

export const messagesQuerySchema = v.object({
  limit: v.optional(v.string()),
  afterSeq: v.optional(v.string()),
  beforeSeq: v.optional(v.string()),
  roles: v.optional(v.string()),
});

export const nativeHistoryQuerySchema = v.object({
  cursor: v.optional(v.string()),
  limit: v.optional(v.string()),
});

export const sessionSearchQuerySchema = v.object({
  q: v.optional(v.string()),
  workspaceId: v.optional(v.string()),
  adapterId: v.optional(v.string()),
  cwd: v.optional(v.string()),
  limit: v.optional(v.string()),
  mode: v.optional(v.picklist(['keyword', 'regex'])),
  pattern: v.optional(v.string()),
  scope: v.optional(recallScopeSchema),
  includeNative: v.optional(v.string()),
});

export const sessionRecallQuerySchema = v.object({
  q: v.optional(v.string()),
  aroundSeq: v.optional(v.string()),
  maxChars: v.optional(v.string()),
  lastTurns: v.optional(v.string()),
  view: v.optional(recallViewSchema),
  grep: v.optional(v.string()),
  lines: v.optional(v.string()),
  maxTokens: v.optional(v.string()),
});

export const sessionViewQuerySchema = v.object({
  view: v.optional(recallViewSchema),
  grep: v.optional(v.string()),
  query: v.optional(v.string()),
  q: v.optional(v.string()),
  lines: v.optional(v.string()),
  contextLines: v.optional(v.string()),
  cursor: v.optional(v.string()),
  maxChars: v.optional(v.string()),
  maxTokens: v.optional(v.string()),
});

export const recallPreviewInputSchema = v.object({
  text: v.optional(v.string()),
  query: v.optional(v.string()),
  scope: v.optional(recallScopeSchema),
  maxSessions: v.optional(positiveFiniteNumber),
  maxTokens: v.optional(positiveFiniteNumber),
});

export const pointerResolveSchema = v.object({
  startLine: v.pipe(v.number(), v.finite(), v.gtValue(0)),
  endLine: v.pipe(v.number(), v.finite(), v.gtValue(0)),
  projectionHeadSeq: v.optional(v.number()),
  source: v.optional(v.string()),
  maxTokens: v.optional(positiveFiniteNumber),
  contextLines: v.optional(v.pipe(v.number(), v.finite(), v.minValue(0))),
});

export const mcpQuerySchema = v.object({
  refresh: v.optional(v.string()),
});
