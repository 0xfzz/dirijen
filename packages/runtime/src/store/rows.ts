/**
 * Runtime-store row decoders: SQLite JSON text -> protocol records.
 */
import { isRecord, type PendingAttention, type Session, type StreamItem } from '@dirijen/protocol';
import { isPendingAttentionRecord, isSessionRecord, isStreamItemRecord } from '../store-validators.ts';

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
      if (!isSessionRecord(parsed)) {
        warn('skipping malformed SQLite session row');
        continue;
      }
      // Strip the removed lineage field from legacy records.
      if (isRecord(parsed)) delete parsed['handoffFrom'];
      // Deliberately NOT normalized: `availableEfforts` absence tells clients
      // that a persisted session predates effort learning.
      out.push([
        parsed.id,
        { ...parsed, commands: parsed.commands ?? [], forkFrom: parsed.forkFrom ?? null },
      ]);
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
      if (!isPendingAttentionRecord(parsed)) {
        warn('skipping malformed SQLite attention row');
        continue;
      }
      out.push(parsed);
    } catch {
      warn('skipping malformed SQLite attention row');
    }
  }
  return out;
}

export function decodeStreamItemJson(raw: string): StreamItem | undefined {
  try {
    const parsed: unknown = JSON.parse(raw);
    return isStreamItemRecord(parsed) ? parsed : undefined;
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
