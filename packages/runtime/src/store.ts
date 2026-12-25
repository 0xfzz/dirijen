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
 *
 * This module is the facade; SQL/statement preparation, open/load orchestration,
 * search indexing, coalesced writes, locking/permissions, and row decoding live
 * in focused `store/*` modules.
 */

import { resolveHomeDir, resolveStateDir, type SqlDriver } from '@dirijen/platform';
import type {
  AdapterCtx,
  PendingAttention,
  RecallStats,
  Session,
  SessionSearchHit,
  SessionSearchQuery,
  StreamItem,
} from '@dirijen/protocol';
import { RUNTIME_DEFAULTS } from './defaults.ts';
import { putAttentionInMemory } from './store/attention.ts';
import { createCoalescedSessionWriter } from './store/coalesce.ts';
import { loadStoreState } from './store/load.ts';
import { createStateLock, secureDbPermissions } from './store/lock.ts';
import { decodeStreamItemRows } from './store/rows.ts';
import { createSearchIndexer } from './store/search-index.ts';
import {
  deleteSessionInMemory,
  deleteSessionRows,
  putSessionInMemory,
  sessionRequestsOf,
  touchSessionInMemory,
} from './store/sessions.ts';
import { emptyStoreStatements, type StoreDatabase } from './store/statements.ts';
import { eventMeta } from './store-migrate.ts';
import { collectRecallStats, runSessionSearch } from './store-search-query.ts';

export interface Store {
  /** True for a read-only observer store: no lock, no writes, mutators no-op. */
  readonly readonly: boolean;
  /** Keyword/regex search over the session index (empty query = most recent first). */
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
  /** Recall ranking/search policy overrides used by store.search fallback paths. */
  recallPolicy?: Partial<import('./recall/config.ts').RecallPolicy>;
  /** Search index/cap overrides. */
  searchLimits?: Partial<import('./limits.ts').SearchLimits>;
}

const DB_FILE = 'dirijen.db';
const LOCK = 'dirijen.lock';

export function defaultStateDir(ctx: AdapterCtx): string {
  // Match CLI/web precedence through the platform resolver: DIRIJEN_STATE_DIR
  // (resolved against cwd), then HOME/USERPROFILE, then the ctx home fallback,
  // then <home>/.dirijen. Working-directory artifacts live under <cwd>/.ansambel.
  const env = ctx.env();
  return resolveStateDir({
    env,
    homeDir: resolveHomeDir(env, ctx.homeDir()),
    cwd: ctx.cwd(),
  });
}

export function createStore(ctx: AdapterCtx, opts: StoreOptions): Store {
  const { dir } = opts;
  const file = (name: string): string => `${dir}/${name}`;

  const sessions = new Map<string, Session>();
  const requests = new Map<string, PendingAttention>();
  const dirtySessions = new Map<string, Session>();
  const retain = Math.max(1, opts.retain ?? RUNTIME_DEFAULTS.history.limit);
  const pruneInterval = Math.max(RUNTIME_DEFAULTS.store.pruneMinInterval, Math.floor(retain / 2));
  const readOnly = opts.readOnly ?? false;
  const database: StoreDatabase = { db: null, statements: emptyStoreStatements(), handle: null };
  let closed = false;
  let appendsSincePrune = 0;

  const sessionMaps = { sessions, requests, dirtySessions };
  const stateLock = createStateLock(ctx, dir, file(LOCK));
  const indexer = createSearchIndexer({ ctx, sessions, readOnly, database });

  const coalesced = createCoalescedSessionWriter({
    ctx,
    dirtySessions,
    readOnly,
    isClosed: () => closed,
    writeDirty: (dirty) => {
      const { db, statements } = database;
      if (!db || !statements.upsertSession) return;
      db.exec('BEGIN IMMEDIATE;');
      try {
        for (const session of dirty) {
          statements.upsertSession.run(session.id, JSON.stringify(session), session.updatedAt);
          indexer.indexSessionMeta(session);
        }
        db.exec('COMMIT;');
      } catch (error) {
        db.exec('ROLLBACK;');
        throw error;
      }
    },
  });

  const store: Store = {
    readonly: readOnly,

    search(query: SessionSearchQuery): SessionSearchHit[] {
      return runSessionSearch(
        {
          sessions,
          db: database.db,
          searchStmt: database.statements.search,
          chunkListStmt: database.statements.chunkList,
          logWarning: (msg, error) => ctx.log.warn({ msg, error: String(error) }),
        },
        query,
        {
          ...(opts.recallPolicy !== undefined ? { recallPolicy: opts.recallPolicy } : {}),
          ...(opts.searchLimits !== undefined ? { searchLimits: opts.searchLimits } : {}),
        },
      );
    },

    putSession(session) {
      if (readOnly) return;
      putSessionInMemory(sessionMaps, session, (next) => {
        const { statements } = database;
        if (!closed && statements.upsertSession) {
          statements.upsertSession.run(next.id, JSON.stringify(next), next.updatedAt);
          indexer.indexSessionMeta(next);
        }
      });
    },
    touchSession(session) {
      if (readOnly) return;
      touchSessionInMemory(sessionMaps, session, () => {
        if (!closed) coalesced.schedule();
      });
      if (closed) dirtySessions.delete(session.id);
    },
    getSession: (id) => sessions.get(id),
    allSessions: () => [...sessions.values()],
    deleteSession(id) {
      if (readOnly) return;
      deleteSessionInMemory(sessionMaps, id);
      if (!closed) {
        const { statements } = database;
        deleteSessionRows(id, {
          deleteAttentionForSession: statements.deleteAttentionForSession,
          deleteSession: statements.deleteSession,
          deleteSearchSession: statements.searchDeleteSession,
          deleteChunkSession: statements.chunkDeleteSession,
        });
      }
    },

    putRequest(record) {
      if (readOnly) return;
      const upsert = closed ? null : database.statements.upsertAttention;
      putAttentionInMemory(requests, record, upsert);
    },
    getRequest: (id) => requests.get(id),
    sessionRequests: (sessionId) => sessionRequestsOf(requests, sessionId),

    append(item) {
      const { db, statements } = database;
      if (readOnly || closed || !db || !statements.insertEvent) return;
      const { sessionId, eventType } = eventMeta(item);
      statements.insertEvent.run(item.seq, sessionId, item.stream, eventType, JSON.stringify(item));
      indexer.indexItem(item);
      appendsSincePrune += 1;
      if (appendsSincePrune >= pruneInterval && statements.pruneEvents) {
        appendsSincePrune = 0;
        statements.pruneEvents.run(retain);
      }
    },

    async readLog() {
      const readLogStmt = database.statements.readLog;
      if (!readLogStmt) return [];
      const rows = readLogStmt.all(retain) as Array<{ data_json: string }>;
      return decodeStreamItemRows(rows, (msg) => ctx.log.warn({ msg }));
    },

    async load() {
      await loadStoreState({
        ctx,
        dir,
        dbPath: file(DB_FILE),
        retain,
        readOnly,
        unlocked: opts.unlocked ?? false,
        sqlDriver: opts.sqlDriver,
        stateLock,
        database,
        sessions,
        requests,
        rebuildIndex: () => indexer.rebuild(),
      });
    },

    recallStats(): RecallStats {
      return collectRecallStats(database.db, sessions.size);
    },

    rebuildSearchIndex(): RecallStats {
      if (readOnly) return store.recallStats();
      return indexer.rebuild();
    },

    async flush() {
      coalesced.flush();
      indexer.flushPendingDeltas();
      const { db, statements } = database;
      if (readOnly || !db || closed) return;
      statements.pruneEvents?.run(retain);
      db.exec('PRAGMA wal_checkpoint(PASSIVE);');
      await secureDbPermissions(ctx, file(DB_FILE));
    },

    async close() {
      if (closed) return;
      // Coalesced touches must reach disk before the checkpoint/close below.
      try {
        coalesced.flush();
        indexer.flushPendingDeltas();
      } catch (error) {
        ctx.log.error({ msg: 'flushing dirty sessions on close failed', error: String(error) });
      }
      closed = true;
      try {
        const { db, statements, handle } = database;
        if (db) {
          if (!readOnly) {
            statements.pruneEvents?.run(retain);
            handle?.checkpoint('TRUNCATE');
          }
          if (handle !== null) await handle.closeAsync();
          else db.close();
          database.db = null;
          database.handle = null;
        }
        if (!readOnly) await secureDbPermissions(ctx, file(DB_FILE));
      } finally {
        await stateLock.release();
      }
    },
  };

  return store;
}
