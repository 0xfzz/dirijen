/**
 * Search indexer for the core store: chunk writes, coalesced stream deltas,
 * session metadata chunks, and full rebuilds.
 */
import {
  type AdapterCtx,
  isDeltaStreamItem,
  type RecallStats,
  type Session,
  type StreamItem,
} from '@dirijen/protocol';
import { RUNTIME_DEFAULTS } from '../defaults.ts';
import { extractIndexText, SEARCH_INDEX_VERSION } from '../store-search.ts';
import { collectRecallStats } from '../store-search-query.ts';
import { appendPendingDelta, type PendingDelta } from './deltas.ts';
import { STORE_SQL } from './queries.ts';
import { decodeStreamItemJson } from './rows.ts';
import type { StoreDatabase } from './statements.ts';

export interface SearchIndexerDeps {
  readonly ctx: AdapterCtx;
  readonly sessions: ReadonlyMap<string, Session>;
  readonly readOnly: boolean;
  readonly database: StoreDatabase;
}

export interface SearchIndexer {
  indexItem(item: StreamItem): void;
  indexSessionMeta(session: Session): void;
  flushDelta(sessionId: string): void;
  flushPendingDeltas(): void;
  rebuild(): RecallStats;
}

export function createSearchIndexer(deps: SearchIndexerDeps): SearchIndexer {
  const { ctx, sessions, readOnly, database } = deps;
  const pendingDeltas = new Map<string, PendingDelta>();

  const indexChunk = (
    sessionId: string,
    seq: number,
    role: string,
    title: string,
    cwd: string,
    content: string,
    blockType: string | null = null,
  ): void => {
    const { statements } = database;
    if (readOnly || !statements.searchInsert || !statements.chunkUpsert) return;
    const body = content.slice(0, RUNTIME_DEFAULTS.store.searchChunkChars);
    statements.searchDeleteChunk?.run(sessionId, seq);
    statements.searchInsert.run(sessionId, seq, role, title, cwd, body);
    statements.chunkUpsert.run(sessionId, seq, role, body, blockType, 'dirijen-log');
  };

  const flushDelta = (sessionId: string, map: Map<string, PendingDelta> = pendingDeltas): void => {
    const pending = map.get(sessionId);
    if (pending === undefined) return;
    map.delete(sessionId);
    const session = sessions.get(sessionId);
    indexChunk(
      sessionId,
      pending.seq,
      'assistant',
      session?.title ?? '',
      session?.cwd ?? '',
      pending.content,
      pending.kind === 'thinking' ? 'thinking' : 'text',
    );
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
    const session = sessions.get(item.sessionId);
    indexChunk(
      item.sessionId,
      item.seq,
      indexed.role,
      session?.title ?? '',
      session?.cwd ?? '',
      indexed.text,
      indexed.blockType ?? null,
    );
  };

  const indexSessionMeta = (session: Session): void => {
    const title = session.title ?? '';
    const body = [title, session.cwd].filter(Boolean).join(' ');
    indexChunk(session.id, 0, 'session', title, session.cwd, body);
  };

  const rebuild = (): RecallStats => {
    const db = database.db;
    const { statements } = database;
    const stats = (): RecallStats => collectRecallStats(db, sessions.size);
    if (!db || readOnly) return stats();
    if (!statements.clearSearch || !statements.clearChunks || !statements.metaSet) return stats();
    db.exec('BEGIN IMMEDIATE;');
    try {
      statements.clearSearch.run();
      statements.clearChunks.run();
      for (const session of sessions.values()) indexSessionMeta(session);
      const pending = new Map<string, PendingDelta>();
      const eventRows = db.prepare(STORE_SQL.selectEventDataRows).all() as Array<{ data_json: string }>;
      for (const row of eventRows) {
        const parsed = decodeStreamItemJson(row.data_json);
        if (parsed === undefined || !parsed.sessionId) continue;
        indexItem(parsed, pending);
      }
      for (const sessionId of [...pending.keys()]) flushDelta(sessionId, pending);
      const countRow = db.prepare(STORE_SQL.countSearchChunks).get() as { n?: number } | undefined;
      const chunks = countRow?.n ?? 0;
      statements.metaSet.run('search_index_version', String(SEARCH_INDEX_VERSION));
      statements.metaSet.run('search_last_backfill', String(ctx.clock.now()));
      db.exec('COMMIT;');
      return {
        sessions: sessions.size,
        chunks,
        indexVersion: SEARCH_INDEX_VERSION,
        sources: { 'dirijen-log': chunks },
      };
    } catch (error) {
      try {
        db.exec('ROLLBACK;');
      } catch {
        /* ignore rollback failure */
      }
      throw error;
    }
  };

  return {
    indexItem: (item) => indexItem(item),
    indexSessionMeta,
    flushDelta: (sessionId) => flushDelta(sessionId),
    flushPendingDeltas() {
      for (const sessionId of [...pendingDeltas.keys()]) flushDelta(sessionId);
    },
    rebuild,
  };
}
