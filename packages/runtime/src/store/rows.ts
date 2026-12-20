/**
 * Runtime-store row decoders: SQLite JSON text -> protocol records.
 */
import type { PendingAttention, Session, StreamItem } from '@dirijen/protocol';
import {
  decodePendingAttentionRecord,
  decodeSessionRecord,
  decodeStreamItemRecord,
} from '../store-validators.ts';

type Warn = (message: string) => void;

/** Decode persisted session rows, normalizing fields added after older records. */
export function decodeSessionRows(
  rows: ReadonlyArray<{ data_json: string }>,
  warn: Warn,
): Array<[string, Session]> {
  const out: Array<[string, Session]> = [];
  for (const row of rows) {
    try {
      const parsed: unknown = JSON.parse(row.data_json);
      const decoded = decodeSessionRecord(parsed);
      if (decoded === undefined) {
        warn('skipping malformed SQLite session row');
        continue;
      }
      out.push([decoded.id, decoded]);
    } catch {
      warn('skipping malformed SQLite session row');
    }
  }
  return out;
}

export function decodeAttentionRows(
  rows: ReadonlyArray<{ data_json: string }>,
  warn: Warn,
): PendingAttention[] {
  const out: PendingAttention[] = [];
  for (const row of rows) {
    try {
      const parsed: unknown = JSON.parse(row.data_json);
      const decoded = decodePendingAttentionRecord(parsed);
      if (decoded === undefined) {
        warn('skipping malformed SQLite attention row');
        continue;
      }
      out.push(decoded);
    } catch {
      warn('skipping malformed SQLite attention row');
    }
  }
  return out;
}

export function decodeStreamItemJson(raw: string): StreamItem | undefined {
  try {
    return decodeStreamItemRecord(JSON.parse(raw) as unknown);
  } catch {
    return undefined;
  }
}

export function decodeStreamItemRows(rows: ReadonlyArray<{ data_json: string }>, warn: Warn): StreamItem[] {
  const out: StreamItem[] = [];
  for (const row of rows) {
    const decoded = decodeStreamItemJson(row.data_json);
    if (decoded === undefined) {
      warn('skipping malformed SQLite event row');
      continue;
    }
    out.push(decoded);
  }
  return out;
}
