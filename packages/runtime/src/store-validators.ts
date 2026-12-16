/**
 * Structural guards for persisted rows (split out of the old validators module).
 * Persisted rows are untrusted input shaped like our own types: a torn write,
 * a hand-edited file, or a row from an older schema must be skipped loudly
 * (by the caller) rather than cast into the store and poison later reads.
 * These guards are deliberately shallow — they check the fields identity and
 * routing depend on, not every nested field.
 */
import type { PendingAttention, Session, StreamItem } from '@dirijen/protocol';
import { isRecord } from '@dirijen/protocol';

export function isSessionRecord(value: unknown): value is Session {
  return (
    isRecord(value) &&
    typeof value['id'] === 'string' &&
    typeof value['adapterId'] === 'string' &&
    typeof value['cwd'] === 'string' &&
    typeof value['state'] === 'string'
  );
}

export function isStreamItemRecord(value: unknown): value is StreamItem {
  if (!isRecord(value)) return false;
  if (typeof value['seq'] !== 'number') return false;
  if (value['stream'] !== 'agent' && value['stream'] !== 'runtime') return false;
  if (
    value['sessionId'] !== undefined &&
    value['sessionId'] !== null &&
    typeof value['sessionId'] !== 'string'
  ) {
    return false;
  }
  return isRecord(value['event']) && typeof value['event']['type'] === 'string';
}

export function isPendingAttentionRecord(value: unknown): value is PendingAttention {
  return (
    isRecord(value) &&
    isRecord(value['request']) &&
    typeof value['request']['id'] === 'string' &&
    typeof value['request']['sessionId'] === 'string'
  );
}
