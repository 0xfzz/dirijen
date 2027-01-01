/**
 * Search indexer for the core store: index entries, coalesced stream deltas,
 * session metadata entries, and non-destructive rebuilds.
 */
import {
  type AdapterCtx,
  isDeltaStreamItem,
  type RecallStats,
  type Session,
  type StreamItem,
} from '@dirijen/protocol';
import { RUNTIME_DEFAULTS } from '../defaults.ts';
import { extractIndexText, isQuickSearchBlock, SEARCH_INDEX_VERSION } from '../store-search.ts';
import { collectRecallStats } from '../store-search-query.ts';
import { appendPendingDelta, type PendingDelta } from './deltas.ts';
import { STORE_SQL } from './queries.ts';
import { decodeStreamItemJson } from './rows.ts';
import { keptRows, type StoredRow } from './search-text.ts';
import type { StoreDatabase } from './statements.ts';
import { packText } from './stored-text.ts';

export interface SearchIndexerDeps {
  readonly ctx: AdapterCtx;
  readonly sessions: ReadonlyMap<string, Session>;
  readonly readOnly: boolean;
  readonly database: StoreDatabase;
  /** Whether Dirijen must keep a session's text because its harness cannot return it. */
  readonly keepsText: (session: Session | undefined) => boolean;
}

export interface SearchIndexer {
  indexItem(item: StreamItem): void;
  indexSessionMeta(session: Session): void;
  /** Forget what was indexed for a deleted session. */
  forgetSession(sessionId: string): void;
  flushDelta(sessionId: string): void;
  flushPendingDeltas(): void;
  rebuild(): RecallStats;
}

interface Entry {
  readonly sessionId: string;
  readonly seq: number;
  readonly role: string;
  readonly blockType: string | null;
  readonly content: string;
}

export function createSearchIndexer(deps: SearchIndexerDeps): SearchIndexer {
  const { ctx, sessions, readOnly, database, keepsText } = deps;
  const pendingDeltas = new Map<string, PendingDelta>();
  /**
   * Set while re-indexing what Dirijen already holds, which must not be stored
   * again. It runs at open, before harness adapters have registered.
   */
  let rebuilding = false;
  /** Title and cwd last indexed per session: sessions are saved far more often than renamed. */
  const indexedMeta = new Map<string, string>();

  /** Add or replace one entry in the word index, found by key. */
  const indexWords = (entry: Entry, body: string): void => {
    const { refId, refInsert, refUpdate, wordsInsert, wordsDelete } = database.statements;
    if (!refId || !refInsert || !refUpdate || !wordsInsert || !wordsDelete) return;
    const session = sessions.get(entry.sessionId);
    const existing = refId.get(entry.sessionId, entry.seq) as { id: number } | null | undefined;
    let id: number | bigint;
    if (existing) {
      id = existing.id;
      wordsDelete.run(id);
      refUpdate.run(entry.role, id);
    } else {
      id = refInsert.run(entry.sessionId, entry.seq, entry.role).lastInsertRowid;
    }
    wordsInsert.run(id, session?.title ?? '', session?.cwd ?? '', body);
  };

  const indexEntry = (entry: Entry): void => {
    if (readOnly) return;
    const body = entry.content.slice(0, RUNTIME_DEFAULTS.store.searchChunkChars);
    if (isQuickSearchBlock(entry.blockType)) indexWords(entry, body);
    if (!rebuilding && keepsText(sessions.get(entry.sessionId))) {
      database.statements.keptUpsert?.run(
        entry.sessionId,
        entry.seq,
        entry.role,
        entry.blockType,
        packText(body),
      );
    }
  };

  const flushDelta = (sessionId: string, map: Map<string, PendingDelta> = pendingDeltas): void => {
    const pending = map.get(sessionId);
    if (pending === undefined) return;
    map.delete(sessionId);
    indexEntry({
      sessionId,
      seq: pending.seq,
      role: 'assistant',
      blockType: pending.kind === 'thinking' ? 'thinking' : 'text',
      content: pending.content,
    });
  };

  const indexItem = (item: StreamItem, map: Map<string, PendingDelta> = pendingDeltas): void => {
    if (!item.sessionId) return;
    const indexed = extractIndexText(item);
    if (indexed?.delta !== undefined) {
      appendPendingDelta(map, item.sessionId, indexed.delta, item.seq, indexed.text, flushDelta);
      return;
    }
    if (!isDeltaStreamItem(item)) flushDelta(item.sessionId, map);
    if (!indexed) return;
    indexEntry({
      sessionId: item.sessionId,
      seq: item.seq,
      role: indexed.role,
      blockType: indexed.blockType ?? null,
      content: indexed.text,
    });
  };

  const indexSessionMeta = (session: Session): void => {
    if (readOnly) return;
    const title = session.title ?? '';
    const key = `${title}\n${session.cwd}`;
    if (indexedMeta.get(session.id) === key) return;
    // Rebuilt from the session itself when shown, so it is never stored as text.
    indexWords(
      { sessionId: session.id, seq: 0, role: 'session', blockType: 'session', content: '' },
      [title, session.cwd].filter(Boolean).join(' '),
    );
    indexedMeta.set(session.id, key);
  };

  const forgetSession = (sessionId: string): void => {
    indexedMeta.delete(sessionId);
    pendingDeltas.delete(sessionId);
  };

  /** Index one row already held as text. */
  const indexStoredRow = (sessionId: string, row: StoredRow): void => {
    if (row.seq === 0) return;
    // Rows older than block types: what a person or the model said is text.
    const spoken = row.role === 'user' || row.role === 'assistant';
    const blockType = row.block_type ?? (spoken ? 'text' : null);
    indexEntry({ sessionId, seq: row.seq, role: row.role, blockType, content: row.content });
  };

  /** Index rows already held as text, one session at a time to bound memory. */
  const indexStoredRows = (): void => {
    const { statements } = database;
    for (const [ids, rows, read] of [
      [statements.legacySessionIds, statements.legacySession, (found: unknown[]) => found as StoredRow[]],
      [statements.keptSessionIds, statements.keptSession, keptRows],
    ] as const) {
      if (!ids || !rows) continue;
      for (const { session_id: sessionId } of ids.all() as Array<{ session_id: string }>) {
        if (!sessions.has(sessionId)) continue;
        for (const row of read(rows.all(sessionId))) indexStoredRow(sessionId, row);
      }
    }
  };

  /**
   * Re-index from everything Dirijen still holds. It only adds and replaces:
   * text that now lives only in a harness stays findable.
   */
  const rebuild = (): RecallStats => {
    const db = database.db;
    const { statements } = database;
    const stats = (): RecallStats => collectRecallStats(db, sessions.size);
    if (!db || readOnly || !statements.metaSet) return stats();
    db.exec('BEGIN IMMEDIATE;');
    rebuilding = true;
    try {
      for (const { session_id: sessionId } of (statements.refSessionIds?.all() ?? []) as Array<{
        session_id: string;
      }>) {
        if (sessions.has(sessionId)) continue;
        statements.wordsDeleteSession?.run(sessionId);
        statements.refDeleteSession?.run(sessionId);
      }
      indexedMeta.clear();
      indexStoredRows();
      const pending = new Map<string, PendingDelta>();
      const eventRows = db.prepare(STORE_SQL.selectEventDataRows).all() as Array<{ data_json: string }>;
      for (const row of eventRows) {
        // Only text is indexed, so shared lists need not be filled back in.
        const parsed = decodeStreamItemJson(row.data_json);
        if (parsed?.sessionId && sessions.has(parsed.sessionId)) indexItem(parsed, pending);
      }
      for (const sessionId of [...pending.keys()]) flushDelta(sessionId, pending);
      for (const session of sessions.values()) indexSessionMeta(session);
      statements.metaSet.run('search_words_version', String(SEARCH_INDEX_VERSION));
      statements.metaSet.run('search_last_backfill', String(ctx.clock.now()));
      db.exec('COMMIT;');
      return stats();
    } catch (error) {
      indexedMeta.clear();
      try {
        db.exec('ROLLBACK;');
      } catch {
        /* ignore rollback failure */
      }
      throw error;
    } finally {
      rebuilding = false;
    }
  };

  return {
    indexItem: (item) => indexItem(item),
    indexSessionMeta,
    forgetSession,
    flushDelta: (sessionId) => flushDelta(sessionId),
    flushPendingDeltas() {
      for (const sessionId of [...pendingDeltas.keys()]) flushDelta(sessionId);
    },
    rebuild,
  };
}
