/**
 * SQLite-backed sessions, attention, and event history. State and database
 * leases are owned per runtime; transcript projections are replayed from the
 * event log. Open/load, writes, search, and release live in `store/*` modules.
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
import type { PromptQueueJournal } from './sessions/session/prompt-journal.ts';
import { putAttentionInMemory } from './store/attention.ts';
import { createCoalescedSessionWriter } from './store/coalesce.ts';
import { closeStoreResources } from './store/lifecycle.ts';
import { loadStoreState } from './store/load.ts';
import { createStateLock, secureDbPermissions } from './store/lock.ts';
import { createSqlPromptJournal } from './store/prompt-journal.ts';
import { createEventRetention } from './store/retention.ts';
import { decodeStreamItemRows } from './store/rows.ts';
import { createSearchIndexer } from './store/search-index.ts';
import { createSearchTextSource } from './store/search-text.ts';
import {
  deleteSessionInMemory,
  deleteSessionRows,
  putSessionInMemory,
  sessionRequestsOf,
  touchSessionInMemory,
} from './store/sessions.ts';
import { createSharedValues } from './store/shared-values.ts';
import { emptyStoreStatements, type StoreDatabase } from './store/statements.ts';
import {
  type CleanupReport,
  type LoadCleanupTranscript,
  runTranscriptCleanup,
} from './store/transcript-cleanup.ts';
import { eventMeta } from './store-migrate.ts';
import { collectRecallStats, runSessionSearch } from './store-search-query.ts';

export interface Store {
  /** True for a read-only observer store: no lock, no writes, mutators no-op. */
  readonly readonly: boolean;
  /** Durable record of prompts waiting in the queue, so a restart can report them. */
  readonly promptJournal?: PromptQueueJournal;
  /** Keyword/regex search over the session index (empty query = most recent first). */
  search(query: SessionSearchQuery): SessionSearchHit[];
  /** Whether the search index holds this session's messages, not only its title. */
  hasIndexedText?(sessionId: string): boolean;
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
   * Read the log back — how a transcript is rebuilt — in ascending `seq` order.
   * Each session keeps its newest `retain` events, so one busy session never
   * costs another its history (adopted sessions can also page their harness's
   * own record).
   */
  readLog(): Promise<StreamItem[]>;
  /** Highest `seq` whose text was folded into an earlier event of the durable log. */
  compactedThrough?(): number;

  load(): Promise<void>;
  flush(): Promise<void>;
  close(): Promise<void>;
  /** Local recall/search index diagnostics. */
  recallStats(): RecallStats;
  /** Rebuild the derived search index from what Dirijen still holds. */
  rebuildSearchIndex(): RecallStats;
  /**
   * Remove message copies left by an older index, after backing the database up
   * and checking each session against its harness transcript.
   */
  cleanupTranscripts?(load: LoadCleanupTranscript): Promise<CleanupReport>;
}

export interface StoreOptions {
  dir: string;
  /** Newest log items kept per session. Default 20 000. */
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
  searchLimits?: Partial<import('./config/limits.ts').SearchLimits>;
  /**
   * Whether the store must keep a session's message text for search. Return
   * `false` only when the session's harness can give the text back. Default: keep.
   */
  keepsText?: (session: Session | undefined) => boolean;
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
  const readOnly = opts.readOnly ?? false;
  const database: StoreDatabase = { db: null, statements: emptyStoreStatements(), handle: null };
  let closed = false;

  const sessionMaps = { sessions, requests, dirtySessions };
  const stateLock = createStateLock(ctx, dir, file(LOCK));
  const indexer = createSearchIndexer({
    ctx,
    sessions,
    readOnly,
    database,
    keepsText: opts.keepsText ?? (() => true),
  });
  const shared = createSharedValues(database);
  const retention = createEventRetention({ ctx, database, retain, shared });

  const coalesced = createCoalescedSessionWriter({
    ctx,
    dirtySessions,
    readOnly,
    isClosed: () => closed,
    writeDirty: (dirty) => {
      const { db, statements } = database;
      if (!db || !statements.upsertSession) {
        throw new Error('writable store must be loaded before flushing sessions');
      }
      db.exec('BEGIN IMMEDIATE;');
      try {
        for (const session of dirty) {
          statements.upsertSession.run(session.id, shared.sessionJson(session), session.updatedAt);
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
    promptJournal: createSqlPromptJournal({
      database: () => (readOnly || closed ? null : database.db),
      warn: (msg) => ctx.log.warn({ msg }),
    }),

    search(query: SessionSearchQuery): SessionSearchHit[] {
      return runSessionSearch(
        {
          sessions,
          db: database.db,
          searchStmt: database.statements.search,
          texts: createSearchTextSource(database),
          logWarning: (msg, error) => ctx.log.warn({ msg, error: String(error) }),
        },
        query,
        {
          ...(opts.recallPolicy !== undefined ? { recallPolicy: opts.recallPolicy } : {}),
          ...(opts.searchLimits !== undefined ? { searchLimits: opts.searchLimits } : {}),
        },
      );
    },

    hasIndexedText: (id) => database.statements.refHasMessages?.get(id) != null,

    putSession(session) {
      if (readOnly) return;
      putSessionInMemory(sessionMaps, session, (next) => {
        const { statements } = database;
        if (!closed && statements.upsertSession) {
          statements.upsertSession.run(next.id, shared.sessionJson(next), next.updatedAt);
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
      indexer.forgetSession(id);
      if (!closed) deleteSessionRows(id, database.statements);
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
      statements.insertEvent.run(item.seq, sessionId, item.stream, eventType, shared.itemJson(item));
      indexer.indexItem(item);
      retention.recordAppend(item);
    },

    async readLog() {
      const readLogStmt = database.statements.readLog;
      if (!readLogStmt) return [];
      const rows = (readLogStmt.all(retain) as Array<{ data_json: string }>).map((row) => ({
        data_json: shared.expand(row.data_json),
      }));
      return decodeStreamItemRows(rows, (msg) => ctx.log.warn({ msg }));
    },

    compactedThrough: () => retention.compactedThrough(),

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
        shared,
        sessions,
        requests,
        rebuildIndex: () => indexer.rebuild(),
        trimEvents: () => retention.trimAll(),
      });
    },

    recallStats(): RecallStats {
      return collectRecallStats(database.db, sessions.size);
    },

    rebuildSearchIndex(): RecallStats {
      if (readOnly) return store.recallStats();
      return indexer.rebuild();
    },

    async cleanupTranscripts(load) {
      if (readOnly) return { cleaned: 0, kept: 0, unreadable: 0 };
      return runTranscriptCleanup({
        ctx,
        database,
        dbPath: file(DB_FILE),
        sessions,
        load,
        isClosed: () => closed,
        reindex: () => indexer.rebuild(),
      });
    },

    async flush() {
      coalesced.flush();
      indexer.flushPendingDeltas();
      const { db } = database;
      if (readOnly || !db || closed) return;
      retention.flush();
      db.exec('PRAGMA wal_checkpoint(PASSIVE);');
      await secureDbPermissions(ctx, file(DB_FILE));
    },

    async close() {
      if (closed) return;
      let flushFailure: { readonly error: unknown } | undefined;
      try {
        coalesced.flush();
        indexer.flushPendingDeltas();
      } catch (error) {
        flushFailure = { error };
        ctx.log.error({ msg: 'flushing dirty sessions on close failed', error: String(error) });
      }
      closed = true;
      await closeStoreResources({
        ctx,
        database,
        flushFailure,
        readOnly,
        applyRetention: () => retention.flush(),
        stateFile: file(DB_FILE),
        stateLock,
      });
    },
  };

  return store;
}
