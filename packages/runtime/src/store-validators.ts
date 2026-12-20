/**
 * Valibot-backed structural guards for persisted rows (split out of the old
 * validators module). Persisted rows are untrusted input shaped like our own
 * types: a torn write, a hand-edited file, or a row from an older schema must
 * be skipped loudly (by the caller) rather than cast into the store and poison
 * later reads. These schemas validate the fields identity and routing depend
 * on, not every nested field.
 */

import type { PendingAttention, Session, StreamItem } from '@dirijen/protocol';
import * as v from 'valibot';

const SessionRecordSchema = v.looseObject({
  id: v.string(),
  adapterId: v.string(),
  cwd: v.string(),
  state: v.string(),
});

const StreamItemRecordSchema = v.looseObject({
  seq: v.number(),
  stream: v.picklist(['agent', 'runtime'] as const),
  sessionId: v.optional(v.nullable(v.string())),
  event: v.looseObject({
    type: v.string(),
  }),
});

const PendingAttentionRecordSchema = v.looseObject({
  request: v.looseObject({
    id: v.string(),
    sessionId: v.string(),
  }),
});

export function isSessionRecord(value: unknown): value is Session {
  return v.safeParse(SessionRecordSchema, value).success;
}

export function isStreamItemRecord(value: unknown): value is StreamItem {
  return v.safeParse(StreamItemRecordSchema, value).success;
}

export function isPendingAttentionRecord(value: unknown): value is PendingAttention {
  return v.safeParse(PendingAttentionRecordSchema, value).success;
}
