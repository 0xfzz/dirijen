/**
 * The session store: sessions, attention, and the event log backed by SQLite
 * (`bun:sqlite` via `SqlDriver` in WAL mode).
 *
 * All mutable state lives inside each `Store` instance — there is no shared
 * database handle across runtimes. The event log is the durable record; the
 * transcript is rebuilt by replaying it through the projector, so the two can
 * never disagree (FR-9).
 *
 * Core owns the `core_*` tables in `<stateDir>/dirijen.db`. A client such as the
 * web server opens that same file for its own tables; schema ownership stays
 * split by table prefix, never by file.
 */

import { join, resolve } from 'node:path';
import {
  createDefaultSqlDriver,
  ensureColumn,
  type SqlDatabase,
  type SqlDriver,
  type SqlStatement,
} from '@dirijen/platform';
import type {
  AdapterCtx,
  PendingAttention,
  RecallStats,
  Session,
  SessionSearchHit,
  SessionSearchQuery,
  StreamItem,
} from '@dirijen/protocol';
import { isRecord } from '@dirijen/protocol';
import { DEFAULT_HISTORY_LIMIT } from './defaults.ts';
import { putAttentionInMemory } from './store/attention.ts';
import { appendPendingDelta, type PendingDelta } from './store/deltas.ts';
import { createStateLock, secureDbPermissions } from './store/lock.ts';
import {
  decodeAttentionRows,
  decodeSessionRows,
  decodeStreamItemJson,
  decodeStreamItemRows,
} from './store/rows.ts';
import {
  deleteSessionInMemory,
  deleteSessionRows,
  putSessionInMemory,
  sessionRequestsOf,
  touchSessionInMemory,
} from './store/sessions.ts';
import { eventMeta, migrateLegacyState } from './store-migrate.ts';
import { CORE_SCHEMA_SQL } from './store-schema.ts';
import { extractIndexText, SEARCH_INDEX_VERSION } from './store-search.ts';
import { collectRecallStats, runSessionSearch } from './store-search-query.ts';

export interface Store {
  /** True for a read-only observer store: no lock, no writes, mutators no-op. */
  readonly readonly: boolean;
  /** Keyword search over the session index (empty query = most recent first). */
  search(query: SessionSearchQuery): SessionSearchHit[];
  putSession(session: Session): void;
  /**
   * Mark a session dirty for a coalesced write: rapid touches (usage,
   * commands, config reports) collapse into one transaction on a microtask
   * instead of a synchronous `JSON.stringify` + upsert per touch. The
   * in-memory record is updated immediately, exactly like `putSession`;
   * only the disk write is deferred (`flush()`/`close()` force it).
   */
  touchSession(session: Session): void;
  getSession(id: string): Session | undefined;
  allSessions(): Session[];
  deleteSession(id: string): void;

  putRequest(record: PendingAttention): void;
  getRequest(id: string): PendingAttention | undefined;
  sessionRequests(sessionId: string): PendingAttention[];

  /** Append to the durable log. Synchronous in WAL mode; ordered. */
  append(item: StreamItem): void;
  /**
   * Read the log back — how a transcript is rebuilt. Returns only the newest
   * `retain` items in ascending `seq` order, so memory stays bounded. This is a
   * tail slice, not a cursor walk: events older than `retain` are gone from
   * core's view (adopted sessions can still page their harness's own record).
   */
  readLog(): Promise<StreamItem[]>;

  load(): Promise<void>;
  flush(): Promise<void>;
  close(): Promise<void>;
  /** Local recall/search index diagnostics. */
  recallStats(): RecallStats;
  /** Rebuild the derived FTS/chunk index from the retained event log. */
  rebuildSearchIndex(): RecallStats;
}

export interface StoreOptions {
  dir: string;
  /** Newest log items kept in SQLite and memory. Default 20 000. */
  retain?: number;
  /** Skip the stateDir lock (tests that deliberately share a dir). */
  unlocked?: boolean;
  /** Runtime SQL driver overriding the built-in SQLite opener. */
  sqlDriver?: SqlDriver;
  /**
   * Open the database read-only (WAL): take no state lock, create nothing,
   * and turn every mutator into a no-op. For concurrent observers while the
   * owning runtime writes.
   */
  readOnly?: boolean;
}

const DB_FILE = 'dirijen.db';
const LOCK = 'dirijen.lock';

export function defaultStateDir(ctx: AdapterCtx): string {
  const configured = ctx.env()['DIRIJEN_STATE_DIR']?.trim();
  return configured ? resolve(ctx.cwd(), configured) : join(ctx.homeDir(), '.dirijen');
}

export function createStore(ctx: AdapterCtx, opts: StoreOptions): Store {
  const { dir } = opts;
  const file = (name: string): string => `${dir}/${name}`;

  const sessions = new Map<string, Session>();
  const requests = new Map<string, PendingAttention>();
  const retain = Math.max(1, opts.retain ?? DEFAULT_HISTORY_LIMIT);
  const pruneInterval = Math.max(50, Math.floor(retain / 2));
  const readOnly = opts.readOnly ?? false;

  let db: SqlDatabase | null = null;
  let closed = false;
  let appendsSincePrune = 0;

  let upsertSessionStmt: SqlStatement | null = null;
  let deleteSessionStmt: SqlStatement | null = null;
  let upsertAttentionStmt: SqlStatement | null = null;
  let deleteAttentionForSessionStmt: SqlStatement | null = null;
  let insertEventStmt: SqlStatement | null = null;
  let readLogStmt: SqlStatement | null = null;
  let pruneEventsStmt: SqlStatement | null = null;
  let searchStmt: SqlStatement | null = null;
  let searchInsertStmt: SqlStatement | null = null;
  let searchDeleteChunkStmt: SqlStatement | null = null;
  let searchDeleteSessionStmt: SqlStatement | null = null;
  let chunkUpsertStmt: SqlStatement | null = null;
  let chunkDeleteSessionStmt: SqlStatement | null = null;
  let chunkListStmt: SqlStatement | null = null;
  let metaGetStmt: SqlStatement | null = null;
  let metaSetStmt: SqlStatement | null = null;
  let clearSearchStmt: SqlStatement | null = null;
  let clearChunksStmt: SqlStatement | null = null;

  /** Sessions touched since the last coalesced flush, keyed by id. */
  const dirtySessions = new Map<string, Session>();
  const sessionMaps = { sessions, requests, dirtySessions };
  let touchFlushScheduled = false;

  /** Index one chunk: replace its FTS row, then keep the plain row for fallback scans. */
  const indexChunk = (
    sessionId: string,
    seq: number,
    role: string,
    title: string,
    cwd: string,
    content: string,
    blockType: string | null = null,
  ): void => {
    if (readOnly || !searchInsertStmt || !chunkUpsertStmt) return;
    const body = content.slice(0, 8000);
    searchDeleteChunkStmt?.run(sessionId, seq);
    searchInsertStmt.run(sessionId, seq, role, title, cwd, body);
    chunkUpsertStmt.run(sessionId, seq, role, body, blockType, 'dirijen-log');
  };

  const pendingDeltas = new Map<string, PendingDelta>();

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

  /** Coalesce streamed text/thinking deltas into one chunk per contiguous run. */
  const indexItem = (item: StreamItem, map: Map<string, PendingDelta>): void => {
    if (!item.sessionId || !isRecord(item.event)) return;
    const event = item.event;
    if (item.stream === 'agent' && (event.type === 'text.delta' || event.type === 'thinking.delta')) {
      const text = typeof event.text === 'string' ? event.text : '';
      if (text === '') return;
      appendPendingDelta(
        map,
        item.sessionId,
        event.type === 'text.delta' ? 'text' : 'thinking',
        item.seq,
        text,
        flushDelta,
      );
      return;
    }
    flushDelta(item.sessionId, map);
    const indexed = extractIndexText(item);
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

  /** The seq-0 chunk every session carries: its title and working directory. */
  const metaChunk = (session: Session): void => {
    const title = session.title ?? '';
    const body = [title, session.cwd].filter(Boolean).join(' ');
    indexChunk(session.id, 0, 'session', title, session.cwd, body);
  };

  /** Write every dirty session in one transaction; a no-op when nothing is dirty or the DB is not open. */
  const flushDirtySessions = (): void => {
    if (dirtySessions.size === 0) return;
    const dirty = [...dirtySessions.values()];
    dirtySessions.clear();
    if (readOnly || closed || !db || !upsertSessionStmt) return;
    db.exec('BEGIN IMMEDIATE;');
    try {
      for (const session of dirty) {
        upsertSessionStmt.run(session.id, JSON.stringify(session), session.updatedAt);
        metaChunk(session);
      }
      db.exec('COMMIT;');
    } catch (error) {
      db.exec('ROLLBACK;');
      throw error;
    }
  };

  /** Schedule the single microtask flush that `touchSession` coalesces into. */
  const scheduleTouchFlush = (): void => {
    if (touchFlushScheduled || closed) return;
    touchFlushScheduled = true;
    queueMicrotask(() => {
      touchFlushScheduled = false;
      // A scheduled flush has no caller to throw to; log instead of crashing.
      try {
        flushDirtySessions();
      } catch (error) {
        ctx.log.error({ msg: 'flushing coalesced session touches failed', error: String(error) });
      }
    });
  };

  const stateLock = createStateLock(ctx, dir, file(LOCK));

  const rebuildIndex = (): RecallStats => {
    if (!db || readOnly) return store.recallStats();
    if (!clearSearchStmt || !clearChunksStmt || !metaSetStmt) return store.recallStats();
    db.exec('BEGIN IMMEDIATE;');
    try {
      clearSearchStmt.run();
      clearChunksStmt.run();
      for (const session of sessions.values()) metaChunk(session);
      const pending = new Map<string, PendingDelta>();
      const eventRows = db.prepare('SELECT data_json FROM core_events ORDER BY seq ASC').all() as Array<{
        data_json: string;
      }>;
      for (const row of eventRows) {
        const parsed = decodeStreamItemJson(row.data_json);
        if (parsed === undefined || !parsed.sessionId) continue;
        indexItem(parsed, pending);
      }
      for (const sessionId of [...pending.keys()]) flushDelta(sessionId, pending);
      const countRow = db.prepare('SELECT COUNT(*) AS n FROM core_search_chunks').get() as
        | { n?: number }
        | undefined;
      const chunks = countRow?.n ?? 0;
      metaSetStmt.run('search_index_version', String(SEARCH_INDEX_VERSION));
      metaSetStmt.run('search_last_backfill', String(ctx.clock.now()));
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

  const store: Store = {
    readonly: readOnly,

    search(query: SessionSearchQuery): SessionSearchHit[] {
      return runSessionSearch(
        {
          sessions,
          db,
          searchStmt,
          chunkListStmt,
          logWarning: (msg, error) => ctx.log.warn({ msg, error: String(error) }),
        },
        query,
      );
    },

    putSession(session) {
      if (readOnly) return;
      putSessionInMemory(sessionMaps, session, (next) => {
        if (!closed && upsertSessionStmt) {
          upsertSessionStmt.run(next.id, JSON.stringify(next), next.updatedAt);
          metaChunk(next);
        }
      });
    },
    touchSession(session) {
      if (readOnly) return;
      touchSessionInMemory(sessionMaps, session, () => {
        if (!closed) scheduleTouchFlush();
      });
      if (closed) sessionMaps.dirtySessions.delete(session.id);
    },
    getSession: (id) => sessions.get(id),
    allSessions: () => [...sessions.values()],
    deleteSession(id) {
      if (readOnly) return;
      deleteSessionInMemory(sessionMaps, id);
      if (!closed) {
        deleteSessionRows(id, {
          deleteAttentionForSession: deleteAttentionForSessionStmt,
          deleteSession: deleteSessionStmt,
          deleteSearchSession: searchDeleteSessionStmt,
          deleteChunkSession: chunkDeleteSessionStmt,
        });
      }
    },

    putRequest(record) {
      if (readOnly) return;
      if (closed) putAttentionInMemory(requests, record, null);
      else putAttentionInMemory(requests, record, upsertAttentionStmt);
    },
    getRequest: (id) => requests.get(id),
    sessionRequests: (sessionId) => sessionRequestsOf(requests, sessionId),

    append(item) {
      if (readOnly || closed || !insertEventStmt) return;
      const { sessionId, eventType } = eventMeta(item);
      insertEventStmt.run(item.seq, sessionId, item.stream, eventType, JSON.stringify(item));
      indexItem(item, pendingDeltas);
      appendsSincePrune += 1;
      if (appendsSincePrune >= pruneInterval && pruneEventsStmt) {
        appendsSincePrune = 0;
        pruneEventsStmt.run(retain);
      }
    },

    async readLog() {
      if (!readLogStmt) return [];
      const rows = readLogStmt.all(retain) as Array<{ data_json: string }>;
      return decodeStreamItemRows(rows, (msg) => ctx.log.warn({ msg }));
    },

    async load() {
      const dbPath = file(DB_FILE);
      const driver = opts.sqlDriver ?? createDefaultSqlDriver();
      // Tables present in an opened read-only database. Empty in write mode,
      // where the DDL below creates whatever is missing.
      let existingTables = new Set<string>();

      if (readOnly) {
        // No lock, no directory creation, no DDL and no pragmas (the journal
        // is already WAL): a missing database simply reads as empty state,
        // and every statement stays null so searches return [].
        if (!(await ctx.fs.exists(dbPath))) return;
        db = driver.open(dbPath, { readonly: true });
        existingTables = new Set(
          (
            db.prepare("SELECT name FROM sqlite_master WHERE type IN ('table', 'view')").all() as Array<{
              name: string;
            }>
          ).map((row) => row.name),
        );
        if (existingTables.has('core_events')) {
          readLogStmt = db.prepare(
            'SELECT data_json FROM (SELECT seq, data_json FROM core_events ORDER BY seq DESC LIMIT ?) ORDER BY seq ASC',
          );
        }
        if (existingTables.has('core_session_search')) {
          searchStmt = db.prepare(
            'SELECT session_id, seq, role, body, bm25(core_session_search) AS rank FROM core_session_search WHERE core_session_search MATCH ? ORDER BY rank ASC LIMIT ?',
          );
        }
        if (existingTables.has('core_search_chunks')) {
          chunkListStmt = db.prepare(
            'SELECT session_id, seq, role, content FROM core_search_chunks ORDER BY session_id, seq',
          );
        }
      } else {
        await ctx.fs.mkdir(dir);
        if (!opts.unlocked) await stateLock.acquire();
        db = driver.open(dbPath);
        db.exec(CORE_SCHEMA_SQL);
        // Additive columns for databases created before Recall 2.0.
        ensureColumn(db, 'core_search_chunks', 'block_type', 'TEXT');
        ensureColumn(db, 'core_search_chunks', 'source', "TEXT NOT NULL DEFAULT 'dirijen-log'");
        // Drop the removed capsule table from pre-existing databases.
        db.exec('DROP INDEX IF EXISTS idx_core_handoffs_source; DROP TABLE IF EXISTS core_handoffs;');
        await secureDbPermissions(ctx, dbPath);

        upsertSessionStmt = db.prepare(
          'INSERT OR REPLACE INTO core_sessions (id, data_json, updated_at) VALUES (?, ?, ?)',
        );
        deleteSessionStmt = db.prepare('DELETE FROM core_sessions WHERE id = ?');
        upsertAttentionStmt = db.prepare(
          'INSERT OR REPLACE INTO core_attention (id, session_id, data_json) VALUES (?, ?, ?)',
        );
        deleteAttentionForSessionStmt = db.prepare('DELETE FROM core_attention WHERE session_id = ?');
        insertEventStmt = db.prepare(
          'INSERT OR REPLACE INTO core_events (seq, session_id, stream, event_type, data_json) VALUES (?, ?, ?, ?, ?)',
        );
        readLogStmt = db.prepare(
          'SELECT data_json FROM (SELECT seq, data_json FROM core_events ORDER BY seq DESC LIMIT ?) ORDER BY seq ASC',
        );
        pruneEventsStmt = db.prepare(
          'DELETE FROM core_events WHERE seq <= (SELECT seq FROM core_events ORDER BY seq DESC LIMIT 1 OFFSET ?)',
        );
        searchInsertStmt = db.prepare(
          'INSERT INTO core_session_search (session_id, seq, role, title, cwd, body) VALUES (?, ?, ?, ?, ?, ?)',
        );
        searchDeleteChunkStmt = db.prepare(
          'DELETE FROM core_session_search WHERE session_id = ? AND seq = ?',
        );
        searchDeleteSessionStmt = db.prepare('DELETE FROM core_session_search WHERE session_id = ?');
        chunkUpsertStmt = db.prepare(
          'INSERT OR REPLACE INTO core_search_chunks (session_id, seq, role, content, block_type, source) VALUES (?, ?, ?, ?, ?, ?)',
        );
        chunkDeleteSessionStmt = db.prepare('DELETE FROM core_search_chunks WHERE session_id = ?');
        chunkListStmt = db.prepare(
          'SELECT session_id, seq, role, content FROM core_search_chunks ORDER BY session_id, seq',
        );
        searchStmt = db.prepare(
          'SELECT session_id, seq, role, body, bm25(core_session_search) AS rank FROM core_session_search WHERE core_session_search MATCH ? ORDER BY rank ASC LIMIT ?',
        );
        metaGetStmt = db.prepare('SELECT value FROM core_meta WHERE key = ?');
        metaSetStmt = db.prepare('INSERT OR REPLACE INTO core_meta (key, value) VALUES (?, ?)');
        clearSearchStmt = db.prepare('DELETE FROM core_session_search');
        clearChunksStmt = db.prepare('DELETE FROM core_search_chunks');

        // One-time import from legacy JSON / NDJSON files when SQLite is fresh.
        await migrateLegacyState({
          ctx,
          db,
          dir,
          retain,
          upsertSessionStmt,
          upsertAttentionStmt,
          insertEventStmt,
        });

        pruneEventsStmt.run(retain);
      } // write-mode opening ends; both modes now load what exists

      if (!db) return;
      const sessionRows =
        !readOnly || existingTables.has('core_sessions')
          ? (db.prepare('SELECT data_json FROM core_sessions').all() as Array<{ data_json: string }>)
          : [];
      for (const [id, session] of decodeSessionRows(sessionRows, (msg) => ctx.log.warn({ msg }))) {
        sessions.set(id, session);
      }

      const attentionRows =
        !readOnly || existingTables.has('core_attention')
          ? (db.prepare('SELECT data_json FROM core_attention').all() as Array<{ data_json: string }>)
          : [];
      for (const parsed of decodeAttentionRows(attentionRows, (msg) => ctx.log.warn({ msg }))) {
        requests.set(parsed.request.id, parsed);
      }

      // Versioned search backfill: rebuild once when the index format/version
      // changes, or when a database predates the index entirely (no chunks).
      if (!readOnly && sessions.size > 0 && db) {
        try {
          const versionRow = metaGetStmt?.get('search_index_version') as { value: string } | undefined;
          const version = versionRow ? Number(versionRow.value) : 0;
          const countRow = db.prepare('SELECT COUNT(*) AS n FROM core_search_chunks').get() as
            | { n: number }
            | undefined;
          if (!Number.isFinite(version) || version < SEARCH_INDEX_VERSION || (countRow?.n ?? 0) === 0) {
            rebuildIndex();
          }
        } catch (error) {
          ctx.log.warn({ msg: 'search index backfill failed', error: String(error) });
        }
      }

      // Refresh planner statistics once at open, after DDL, legacy migration,
      // and any search backfill above. Writable only: read-only opens run no
      // pragmas/DDL, so this sits in load()'s common tail behind the guard.
      if (!readOnly && db) {
        try {
          db.exec('PRAGMA optimize;');
        } catch {
          /* best-effort: never fail the open over statistics */
        }
      }
    },

    recallStats(): RecallStats {
      return collectRecallStats(db, sessions.size);
    },

    rebuildSearchIndex(): RecallStats {
      if (readOnly) return store.recallStats();
      return rebuildIndex();
    },

    async flush() {
      flushDirtySessions();
      for (const sessionId of [...pendingDeltas.keys()]) flushDelta(sessionId);
      if (readOnly || !db || closed) return;
      pruneEventsStmt?.run(retain);
      db.exec('PRAGMA wal_checkpoint(PASSIVE);');
      await secureDbPermissions(ctx, file(DB_FILE));
    },

    async close() {
      if (closed) return;
      // Coalesced touches must reach disk before the checkpoint/close below.
      try {
        flushDirtySessions();
        for (const sessionId of [...pendingDeltas.keys()]) flushDelta(sessionId);
      } catch (error) {
        ctx.log.error({ msg: 'flushing dirty sessions on close failed', error: String(error) });
      }
      closed = true;
      try {
        if (db) {
          if (!readOnly) {
            pruneEventsStmt?.run(retain);
            try {
              db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
            } catch {
              /* another shared connection in tests may still hold a lock; db.close() handles cleanup */
            }
          }
          db.close();
          db = null;
        }
        if (!readOnly) await secureDbPermissions(ctx, file(DB_FILE));
      } finally {
        await stateLock.release();
      }
    },
  };

  return store;
}
