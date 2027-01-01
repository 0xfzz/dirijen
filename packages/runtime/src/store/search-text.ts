/**
 * The text Dirijen still stores for search: messages its harness cannot give
 * back, plus rows not yet cleaned out of a database from before the words-only
 * index. Everything else is read from the harness.
 */
import type { StoreDatabase } from './statements.ts';
import { unpackText } from './stored-text.ts';

export interface StoredRow {
  session_id: string;
  seq: number;
  role: string;
  block_type: string | null;
  content: string;
}

export interface SearchTextSource {
  /** Stored text of one indexed row, or `''` when only the harness has it. */
  textAt(sessionId: string, seq: number): string;
  /** Every stored row of one session, in `seq` order. */
  rowsOf(sessionId: string): StoredRow[];
}

/** Rows of `core_kept_messages`, with compressed text restored. */
export const keptRows = (rows: unknown[]): StoredRow[] =>
  (rows as Array<Omit<StoredRow, 'content'> & { content: string | Uint8Array }>).map((row) => ({
    ...row,
    content: unpackText(row.content),
  }));

export function createSearchTextSource(database: StoreDatabase): SearchTextSource | null {
  const { keptText, keptSession, legacyText, legacySession } = database.statements;
  if (!keptText && !legacyText) return null;
  return {
    textAt(sessionId, seq) {
      const row = (keptText?.get(sessionId, seq) ?? legacyText?.get(sessionId, seq)) as
        | { content?: string | Uint8Array }
        | null
        | undefined;
      return row?.content === undefined ? '' : unpackText(row.content);
    },
    rowsOf(sessionId) {
      const kept = keptRows(keptSession?.all(sessionId) ?? []);
      const legacy = (legacySession?.all(sessionId) ?? []) as StoredRow[];
      if (legacy.length === 0) return kept;
      const seen = new Set(kept.map((row) => row.seq));
      return [...kept, ...legacy.filter((row) => !seen.has(row.seq))].sort((a, b) => a.seq - b.seq);
    },
  };
}
