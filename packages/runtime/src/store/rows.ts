/**
 * Runtime-store row decoders: SQLite JSON text -> protocol records.
 */
import type { PendingAttention, Session, StreamItem } from '@dirijen/protocol';
import {
  parsePendingAttentionRecord,
  parseSessionRecord,
  parseStreamItemRecord,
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
      const decoded = parseSessionRecord(parsed);
      if (!decoded.ok) {
        warn(`skipping malformed SQLite session row: ${decoded.error.message}`);
        continue;
      }
      out.push([decoded.value.id, decoded.value]);
    } catch (error) {
      warn(`skipping malformed SQLite session row: ${String(error)}`);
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
      const decoded = parsePendingAttentionRecord(parsed);
      if (!decoded.ok) {
        warn(`skipping malformed SQLite attention row: ${decoded.error.message}`);
        continue;
      }
      out.push(decoded.value);
    } catch (error) {
      warn(`skipping malformed SQLite attention row: ${String(error)}`);
    }
  }
  return out;
}

export function decodeStreamItemJson(raw: string): StreamItem | undefined {
  try {
    const parsed = parseStreamItemRecord(JSON.parse(raw) as unknown);
    return parsed.ok ? parsed.value : undefined;
  } catch {
    return undefined;
  }
}

export function decodeStreamItemRows(rows: ReadonlyArray<{ data_json: string }>, warn: Warn): StreamItem[] {
  const out: StreamItem[] = [];
  for (const row of rows) {
    let decoded: StreamItem | undefined;
    try {
      const parsed = parseStreamItemRecord(JSON.parse(row.data_json) as unknown);
      if (parsed.ok) decoded = parsed.value;
      else warn(`skipping malformed SQLite event row: ${parsed.error.message}`);
    } catch (error) {
      warn(`skipping malformed SQLite event row: ${String(error)}`);
    }
    if (decoded === undefined) continue;
    out.push(decoded);
  }
  return out;
}
