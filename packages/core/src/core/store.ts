/**
 * The session store: sessions, attention, and the event log backed by SQLite
 * (`bun:sqlite` / `node:sqlite` via `SqlDriver` in WAL mode).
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
import type { Session } from '../contract/api.ts';
import type { PendingAttention } from '../contract/attention.ts';
import type { StreamItem } from '../contract/events.ts';
import type { SqlDatabase, SqlDriver, SqlStatement } from '../contract/sql.ts';
import type { CoreCtx } from './ctx.ts';
import { DEFAULT_HISTORY_LIMIT } from './defaults.ts';
import { StateLockedError } from './errors.ts';
import { createDefaultSqlDriver } from './sqlite-driver.ts';
import { eventMeta, migrateLegacyState } from './store-migrate.ts';

export interface Store {
  putSession(session: Session): void;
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
}

export interface StoreOptions {
  dir: string;
  /** Newest log items kept in SQLite and memory. Default 20 000. */
  retain?: number;
  /** Skip the stateDir lock (tests that deliberately share a dir). */
  unlocked?: boolean;
  /** Runtime SQL driver overriding the built-in SQLite opener. */
  sqlDriver?: SqlDriver;
}

const DB_FILE = 'dirijen.db';
const LOCK = 'dirijen.lock';

export function defaultStateDir(ctx: CoreCtx): string {
  const configured = ctx.env().DIRIJEN_STATE_DIR?.trim();
  return configured ? resolve(ctx.cwd(), configured) : join(ctx.homeDir(), '.dirijen');
}

export function createStore(ctx: CoreCtx, opts: StoreOptions): Store {
  const { dir } = opts;
  const file = (name: string): string => `${dir}/${name}`;

  const secureDbPermissions = async (dbPath: string): Promise<void> => {
    if (ctx.process.platform === 'win32') return;
    for (const path of [dbPath, `${dbPath}-wal`, `${dbPath}-shm`]) await ctx.fs.chmodIfExists(path, 0o600);
  };

  const sessions = new Map<string, Session>();
  const requests = new Map<string, PendingAttention>();
  const retain = Math.max(1, opts.retain ?? DEFAULT_HISTORY_LIMIT);
  const pruneInterval = Math.max(50, Math.floor(retain / 2));

  let db: SqlDatabase | null = null;
  let closed = false;
  let locked = false;
  let appendsSincePrune = 0;

  let upsertSessionStmt: SqlStatement | null = null;
  let deleteSessionStmt: SqlStatement | null = null;
  let upsertAttentionStmt: SqlStatement | null = null;
  let deleteAttentionForSessionStmt: SqlStatement | null = null;
  let insertEventStmt: SqlStatement | null = null;
  let readLogStmt: SqlStatement | null = null;
  let pruneEventsStmt: SqlStatement | null = null;

  /**
   * One runtime per stateDir. A lock left by a dead process is stale and taken
   * over; a live holder is a typed refusal, never silent interleaving.
   */
  const acquireLock = async (): Promise<void> => {
    const path = file(LOCK);
    const mine = JSON.stringify({ pid: ctx.process.pid, at: ctx.clock.now() });
    for (let attempt = 0; attempt < 2; attempt += 1) {
      if (await ctx.fs.createExclusive(path, mine)) {
        ctx.process.claimLock(path);
        locked = true;
        return;
      }
      let holder = 0;
      try {
        holder = Number((JSON.parse(await ctx.fs.read(path)) as { pid?: number }).pid);
      } catch {
        /* torn or empty lock: treat as stale */
      }
      if (holder === ctx.process.pid && ctx.process.holdsLock(path)) throw new StateLockedError(dir, holder);
      if (holder === ctx.process.pid || !ctx.process.isAlive(holder)) {
        ctx.log.warn({ msg: 'removing stale state lock', holder });
        await ctx.fs.remove(path);
        continue;
      }
      throw new StateLockedError(dir, holder);
    }
    throw new StateLockedError(dir, -1);
  };

  const releaseLock = async (): Promise<void> => {
    if (!locked) return;
    locked = false;
    ctx.process.releaseLock(file(LOCK));
    await ctx.fs.remove(file(LOCK)).catch(() => undefined);
  };

  const store: Store = {
    putSession(session) {
      sessions.set(session.id, session);
      if (!closed && upsertSessionStmt) {
        upsertSessionStmt.run(session.id, JSON.stringify(session), session.updatedAt);
      }
    },
    getSession: (id) => sessions.get(id),
    allSessions: () => [...sessions.values()],
    deleteSession(id) {
      sessions.delete(id);
      for (const [reqId, record] of requests) {
        if (record.request.sessionId === id) requests.delete(reqId);
      }
      if (!closed && deleteSessionStmt && deleteAttentionForSessionStmt) {
        deleteAttentionForSessionStmt.run(id);
        deleteSessionStmt.run(id);
      }
    },

    putRequest(record) {
      requests.set(record.request.id, record);
      if (!closed && upsertAttentionStmt) {
        upsertAttentionStmt.run(record.request.id, record.request.sessionId, JSON.stringify(record));
      }
    },
    getRequest: (id) => requests.get(id),
    sessionRequests: (sessionId) => [...requests.values()].filter((r) => r.request.sessionId === sessionId),

    append(item) {
      if (closed || !insertEventStmt) return;
      const { sessionId, eventType } = eventMeta(item);
      insertEventStmt.run(item.seq, sessionId, item.stream, eventType, JSON.stringify(item));
      appendsSincePrune += 1;
      if (appendsSincePrune >= pruneInterval && pruneEventsStmt) {
        appendsSincePrune = 0;
        pruneEventsStmt.run(retain);
      }
    },

    async readLog() {
      if (!readLogStmt) return [];
      const rows = readLogStmt.all(retain) as Array<{ data_json: string }>;
      const items: StreamItem[] = [];
      for (const row of rows) {
        try {
          items.push(JSON.parse(row.data_json) as StreamItem);
        } catch {
          ctx.log.warn({ msg: 'skipping malformed SQLite event row' });
        }
      }
      return items;
    },

    async load() {
      await ctx.fs.mkdir(dir);
      if (!opts.unlocked) await acquireLock();

      const dbPath = file(DB_FILE);
      db = (opts.sqlDriver ?? createDefaultSqlDriver()).open(dbPath);
      db.exec(`
        PRAGMA journal_mode = WAL;
        PRAGMA synchronous = NORMAL;
        PRAGMA busy_timeout = 5000;
        PRAGMA temp_store = MEMORY;
        CREATE TABLE IF NOT EXISTS core_sessions (
          id TEXT PRIMARY KEY,
          data_json TEXT NOT NULL,
          updated_at INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS core_attention (
          id TEXT PRIMARY KEY,
          session_id TEXT NOT NULL,
          data_json TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_core_attention_session ON core_attention(session_id);
        CREATE TABLE IF NOT EXISTS core_events (
          seq INTEGER PRIMARY KEY,
          session_id TEXT,
          stream TEXT NOT NULL,
          event_type TEXT NOT NULL,
          data_json TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_core_events_session ON core_events(session_id, seq);
      `);
      await secureDbPermissions(dbPath);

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
        'DELETE FROM core_events WHERE seq NOT IN (SELECT seq FROM core_events ORDER BY seq DESC LIMIT ?)',
      );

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

      const sessionRows = db.prepare('SELECT data_json FROM core_sessions').all() as Array<{
        data_json: string;
      }>;
      for (const row of sessionRows) {
        try {
          const s = JSON.parse(row.data_json) as Session;
          // Fields added after older sessions were written. Normalised once here.
          // Deliberately NOT normalised: `availableEfforts`. Its ABSENCE (as
          // opposed to the `[]` a fresh session carries) is the legacy tell
          // clients use to know a persisted session predates effort learning
          // and still needs a warmup to learn its levels (see the web
          // client's `sessionNeedsWarmup`). Backfilling `[]` here would make
          // every legacy session look taught and hide its effort control.
          sessions.set(s.id, { ...s, commands: s.commands ?? [], forkFrom: s.forkFrom ?? null });
        } catch {
          ctx.log.warn({ msg: 'skipping malformed SQLite session row' });
        }
      }

      const attentionRows = db.prepare('SELECT data_json FROM core_attention').all() as Array<{
        data_json: string;
      }>;
      for (const row of attentionRows) {
        try {
          const r = JSON.parse(row.data_json) as PendingAttention;
          requests.set(r.request.id, r);
        } catch {
          ctx.log.warn({ msg: 'skipping malformed SQLite attention row' });
        }
      }
    },

    async flush() {
      if (!db || closed) return;
      pruneEventsStmt?.run(retain);
      db.exec('PRAGMA wal_checkpoint(PASSIVE);');
      await secureDbPermissions(file(DB_FILE));
    },

    async close() {
      if (closed) return;
      closed = true;
      try {
        if (db) {
          pruneEventsStmt?.run(retain);
          try {
            db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
          } catch {
            /* another shared connection in tests may still hold a lock; db.close() handles cleanup */
          }
          db.close();
          db = null;
        }
        await secureDbPermissions(file(DB_FILE));
      } finally {
        await releaseLock();
      }
    },
  };

  return store;
}
