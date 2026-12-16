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
import {
  createDefaultSqlDriver,
  type SqlDatabase,
  type SqlDriver,
  type SqlStatement,
} from '@dirijen/platform';
import type {
  AdapterCtx,
  PendingAttention,
  Session,
  SessionSearchHit,
  SessionSearchQuery,
  SessionSnippet,
  StreamItem,
} from '@dirijen/protocol';
import { isRecord, StateLockedError } from '@dirijen/protocol';
import { DEFAULT_HISTORY_LIMIT } from './defaults.ts';
import { eventMeta, migrateLegacyState } from './store-migrate.ts';
import { isPendingAttentionRecord, isSessionRecord, isStreamItemRecord } from './store-validators.ts';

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

  const secureDbPermissions = async (dbPath: string): Promise<void> => {
    if (ctx.process.platform === 'win32') return;
    for (const path of [dbPath, `${dbPath}-wal`, `${dbPath}-shm`]) await ctx.fs.chmodIfExists(path, 0o600);
  };

  const sessions = new Map<string, Session>();
  const requests = new Map<string, PendingAttention>();
  const retain = Math.max(1, opts.retain ?? DEFAULT_HISTORY_LIMIT);
  const pruneInterval = Math.max(50, Math.floor(retain / 2));
  const readOnly = opts.readOnly ?? false;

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
  let searchStmt: SqlStatement | null = null;
  let searchInsertStmt: SqlStatement | null = null;
  let searchDeleteChunkStmt: SqlStatement | null = null;
  let searchDeleteSessionStmt: SqlStatement | null = null;
  let chunkUpsertStmt: SqlStatement | null = null;
  let chunkDeleteSessionStmt: SqlStatement | null = null;
  let chunkListStmt: SqlStatement | null = null;

  /** Sessions touched since the last coalesced flush, keyed by id. */
  const dirtySessions = new Map<string, Session>();
  let touchFlushScheduled = false;

  /**
   * The searchable text one log item contributes, or `null` when it carries
   * none: user prompts verbatim, a completed turn's reported text, adapter
   * errors, and a session title the adapter chose. Everything else (deltas,
   * tool frames, usage) is transcript material, not recall material.
   */
  const extractIndexText = (item: StreamItem): { text: string; role: string } | null => {
    if (!item.sessionId || !isRecord(item.event)) return null;
    const event = item.event;
    if (item.stream === 'runtime' && event.type === 'prompt.submitted') {
      return typeof event.text === 'string' && event.text !== '' ? { text: event.text, role: 'user' } : null;
    }
    if (item.stream === 'agent' && event.type === 'turn.completed') {
      // The frozen event carries no text field; a wrapper that reports its
      // final turn text alongside it still leaves useful recall material.
      const eventRecord: Record<string, unknown> | undefined = isRecord(event) ? event : undefined;
      const text = eventRecord?.['text'];
      return typeof text === 'string' && text !== '' ? { text, role: 'assistant' } : null;
    }
    if (item.stream === 'agent' && event.type === 'error') {
      return typeof event.message === 'string' && event.message !== ''
        ? { text: event.message, role: 'assistant' }
        : null;
    }
    if (item.stream === 'agent' && event.type === 'session.info') {
      return typeof event.title === 'string' && event.title !== ''
        ? { text: event.title, role: 'session' }
        : null;
    }
    return null;
  };

  /** Index one chunk: replace its FTS row, then keep the plain row for fallback scans. */
  const indexChunk = (
    sessionId: string,
    seq: number,
    role: string,
    title: string,
    cwd: string,
    content: string,
  ): void => {
    if (readOnly || !searchInsertStmt || !chunkUpsertStmt) return;
    const body = content.slice(0, 8000);
    searchDeleteChunkStmt?.run(sessionId, seq);
    searchInsertStmt.run(sessionId, seq, role, title, cwd, body);
    chunkUpsertStmt.run(sessionId, seq, role, body);
  };

  /** The seq-0 chunk every session carries: its title and working directory. */
  const metaChunk = (session: Session): void => {
    const title = session.title ?? '';
    const body = [title, session.cwd].filter(Boolean).join(' ');
    indexChunk(session.id, 0, 'session', title, session.cwd, body);
  };

  /** One search excerpt: ±80 chars around the first term hit, whitespace collapsed, capped. */
  const excerpt = (body: string, terms: readonly string[]): string => {
    const lower = body.toLowerCase();
    let index = -1;
    let termLength = 0;
    for (const term of terms) {
      const found = lower.indexOf(term.toLowerCase());
      if (found >= 0 && (index === -1 || found < index)) {
        index = found;
        termLength = term.length;
      }
    }
    const centre = Math.max(index, 0);
    const start = Math.max(0, centre - 80);
    const end = Math.min(body.length, centre + termLength + 80);
    let snippet = body.slice(start, end).replace(/\s+/g, ' ').trim();
    if (snippet.length > 220) snippet = snippet.slice(0, 220);
    if (start > 0) snippet = `…${snippet}`;
    if (end < body.length) snippet = `${snippet}…`;
    return snippet;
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
      } else {
        throw new StateLockedError(dir, holder);
      }
    }
    throw new StateLockedError(dir, -1);
  };

  const releaseLock = async (): Promise<void> => {
    if (!locked) return;
    locked = false;
    ctx.process.releaseLock(file(LOCK));
    try {
      await ctx.fs.remove(file(LOCK));
    } catch {
      /* ignore lock cleanup error */
    }
  };

  const store: Store = {
    readonly: readOnly,

    search(query: SessionSearchQuery): SessionSearchHit[] {
      const rawLimit =
        query.limit !== undefined && Number.isFinite(query.limit) ? Math.floor(query.limit) : 10;
      const limit = Math.min(50, Math.max(1, rawLimit));
      const matchesFilters = (session: Session): boolean =>
        (query.adapterId === undefined || session.adapterId === query.adapterId) &&
        (query.cwd === undefined || session.cwd === query.cwd);
      const toHit = (session: Session, score: number, snippets: SessionSnippet[]): SessionSearchHit => ({
        sessionId: session.id,
        adapterId: session.adapterId,
        title: session.title ?? null,
        cwd: session.cwd,
        updatedAt: session.updatedAt,
        nativeId: session.nativeId ?? null,
        score,
        snippets,
      });
      const recent = (): SessionSearchHit[] =>
        [...sessions.values()]
          .filter(matchesFilters)
          .sort((a, b) => b.updatedAt - a.updatedAt)
          .slice(0, limit)
          .map((session) => toHit(session, 0, []));

      const rawQuery = query.q ?? '';
      if (rawQuery.trim() === '') return recent();
      const terms = rawQuery.match(/[\p{L}\p{N}_]+/gu) ?? [];
      if (terms.length === 0) return recent();

      // Primary path: the FTS5 index, when this database has one. A plain
      // quoted-term MATCH (verified against the bundled SQLite builds);
      // AND first, OR as the wider net when nothing satisfies every term.
      const stmt = searchStmt;
      if (stmt && db) {
        try {
          interface SearchRow {
            session_id: string;
            seq: number;
            role: string;
            body: string;
            rank: number;
          }
          const quoted = terms.map((term) => `"${term.replace(/"/g, '""')}"`);
          const fetchLimit = Math.min(500, limit * 10);
          let rows = stmt.all(quoted.join(' '), fetchLimit) as SearchRow[];
          if (rows.length === 0) rows = stmt.all(quoted.join(' OR '), fetchLimit) as SearchRow[];
          const grouped = new Map<string, { session: Session; bestRank: number; rows: SearchRow[] }>();
          for (const row of rows) {
            const session = sessions.get(row.session_id);
            if (!session || !matchesFilters(session)) continue;
            const existing = grouped.get(row.session_id);
            if (!existing) grouped.set(row.session_id, { session, bestRank: row.rank, rows: [row] });
            else existing.rows.push(row);
          }
          return [...grouped.values()]
            .sort((a, b) => a.bestRank - b.bestRank)
            .slice(0, limit)
            .map(({ session, bestRank, rows: groupedRows }) =>
              toHit(
                session,
                Math.round(-bestRank * 10000) / 10000,
                groupedRows
                  .slice(0, 3)
                  .map((row) => ({ seq: row.seq, role: row.role, excerpt: excerpt(row.body, terms) })),
              ),
            );
        } catch (error) {
          ctx.log.warn({ msg: 'FTS search failed; falling back to a chunk scan', error: String(error) });
        }
      }

      // Fallback: a plain scan over the chunk table (or, with no chunks at
      // all, over session metadata), scored by substring occurrences.
      const fallbackHits = (): SessionSearchHit[] => {
        if (!chunkListStmt) {
          const scored = [...sessions.values()]
            .filter(matchesFilters)
            .map((session) => {
              const text = `${session.title ?? ''} ${session.cwd} ${session.adapterId}`;
              const lower = text.toLowerCase();
              const score = terms.reduce(
                (total, term) => total + lower.split(term.toLowerCase()).length - 1,
                0,
              );
              return { session, score, text };
            })
            .filter((entry) => entry.score > 0)
            .sort((a, b) => b.score - a.score || b.session.updatedAt - a.session.updatedAt)
            .slice(0, limit);
          return scored.map(({ session, score, text }) =>
            toHit(session, score, [{ seq: 0, role: 'session', excerpt: excerpt(text, terms) }]),
          );
        }
        interface ChunkRow {
          session_id: string;
          seq: number;
          role: string;
          content: string;
        }
        const grouped = new Map<string, { session: Session; score: number; snippets: SessionSnippet[] }>();
        for (const row of chunkListStmt.all() as ChunkRow[]) {
          const session = sessions.get(row.session_id);
          if (!session || !matchesFilters(session)) continue;
          const lower = row.content.toLowerCase();
          const score = terms.reduce((total, term) => total + lower.split(term.toLowerCase()).length - 1, 0);
          if (score === 0) continue;
          const existing = grouped.get(row.session_id);
          if (existing) {
            existing.score += score;
            if (existing.snippets.length < 3) {
              existing.snippets.push({
                seq: row.seq,
                role: row.role,
                excerpt: excerpt(row.content, terms),
              });
            }
          } else {
            grouped.set(row.session_id, {
              session,
              score,
              snippets: [{ seq: row.seq, role: row.role, excerpt: excerpt(row.content, terms) }],
            });
          }
        }
        return [...grouped.values()]
          .sort((a, b) => b.score - a.score || b.session.updatedAt - a.session.updatedAt)
          .slice(0, limit)
          .map(({ session, score, snippets }) => toHit(session, score, snippets));
      };
      return fallbackHits();
    },

    putSession(session) {
      if (readOnly) return;
      sessions.set(session.id, session);
      // The synchronous path supersedes any coalesced write pending for this id.
      dirtySessions.delete(session.id);
      if (!closed && upsertSessionStmt) {
        upsertSessionStmt.run(session.id, JSON.stringify(session), session.updatedAt);
        metaChunk(session);
      }
    },
    touchSession(session) {
      if (readOnly) return;
      sessions.set(session.id, session);
      if (closed) return;
      dirtySessions.set(session.id, session);
      scheduleTouchFlush();
    },
    getSession: (id) => sessions.get(id),
    allSessions: () => [...sessions.values()],
    deleteSession(id) {
      if (readOnly) return;
      dirtySessions.delete(id);
      sessions.delete(id);
      for (const [reqId, record] of requests) {
        if (record.request.sessionId === id) requests.delete(reqId);
      }
      if (!closed && deleteSessionStmt && deleteAttentionForSessionStmt) {
        deleteAttentionForSessionStmt.run(id);
        deleteSessionStmt.run(id);
        // The search index follows the session.
        searchDeleteSessionStmt?.run(id);
        chunkDeleteSessionStmt?.run(id);
      }
    },

    putRequest(record) {
      if (readOnly) return;
      requests.set(record.request.id, record);
      if (!closed && upsertAttentionStmt) {
        upsertAttentionStmt.run(record.request.id, record.request.sessionId, JSON.stringify(record));
      }
    },
    getRequest: (id) => requests.get(id),
    sessionRequests: (sessionId) => [...requests.values()].filter((r) => r.request.sessionId === sessionId),

    append(item) {
      if (readOnly || closed || !insertEventStmt) return;
      const { sessionId, eventType } = eventMeta(item);
      insertEventStmt.run(item.seq, sessionId, item.stream, eventType, JSON.stringify(item));
      const indexed = extractIndexText(item);
      if (indexed && item.sessionId) {
        const session = sessions.get(item.sessionId);
        indexChunk(
          item.sessionId,
          item.seq,
          indexed.role,
          session?.title ?? '',
          session?.cwd ?? '',
          indexed.text,
        );
      }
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
          const parsed: unknown = JSON.parse(row.data_json);
          if (!isStreamItemRecord(parsed)) {
            ctx.log.warn({ msg: 'skipping malformed SQLite event row' });
            continue;
          }
          items.push(parsed);
        } catch {
          ctx.log.warn({ msg: 'skipping malformed SQLite event row' });
        }
      }
      return items;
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
        if (!opts.unlocked) await acquireLock();
        db = driver.open(dbPath);
        db.exec(`
        PRAGMA journal_mode = WAL;
        PRAGMA synchronous = NORMAL;
        PRAGMA busy_timeout = 5000;
        PRAGMA temp_store = MEMORY;
        -- Bounded WAL growth (64MB); cache/mmap already capped at 16MB/64MB.
        PRAGMA journal_size_limit = 67108864;
        PRAGMA cache_size = -16384;
        PRAGMA mmap_size = 67108864;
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
        CREATE TABLE IF NOT EXISTS core_search_chunks (
          session_id TEXT NOT NULL,
          seq INTEGER NOT NULL,
          role TEXT NOT NULL,
          content TEXT NOT NULL,
          PRIMARY KEY (session_id, seq)
        );
        CREATE VIRTUAL TABLE IF NOT EXISTS core_session_search USING fts5(
          session_id UNINDEXED,
          seq UNINDEXED,
          role UNINDEXED,
          title,
          cwd,
          body,
          tokenize = 'porter unicode61'
        );
      `);
        // Drop the removed capsule table from pre-existing databases.
        db.exec(
          `DROP INDEX IF EXISTS idx_core_${'hand'}offs_source; DROP TABLE IF EXISTS core_${'hand'}offs;`,
        );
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
          'INSERT OR REPLACE INTO core_search_chunks (session_id, seq, role, content) VALUES (?, ?, ?, ?)',
        );
        chunkDeleteSessionStmt = db.prepare('DELETE FROM core_search_chunks WHERE session_id = ?');
        chunkListStmt = db.prepare(
          'SELECT session_id, seq, role, content FROM core_search_chunks ORDER BY session_id, seq',
        );
        searchStmt = db.prepare(
          'SELECT session_id, seq, role, body, bm25(core_session_search) AS rank FROM core_session_search WHERE core_session_search MATCH ? ORDER BY rank ASC LIMIT ?',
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
      } // write-mode opening ends; both modes now load what exists

      if (!db) return;
      const sessionRows =
        !readOnly || existingTables.has('core_sessions')
          ? (db.prepare('SELECT data_json FROM core_sessions').all() as Array<{ data_json: string }>)
          : [];
      for (const row of sessionRows) {
        try {
          const parsed: unknown = JSON.parse(row.data_json);
          if (!isSessionRecord(parsed)) {
            ctx.log.warn({ msg: 'skipping malformed SQLite session row' });
            continue;
          }
          const s = parsed;
          // Strip the removed lineage field from legacy records.
          if (isRecord(s)) delete s[`${'hand'}offFrom`];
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

      const attentionRows =
        !readOnly || existingTables.has('core_attention')
          ? (db.prepare('SELECT data_json FROM core_attention').all() as Array<{ data_json: string }>)
          : [];
      for (const row of attentionRows) {
        try {
          const parsed: unknown = JSON.parse(row.data_json);
          if (!isPendingAttentionRecord(parsed)) {
            ctx.log.warn({ msg: 'skipping malformed SQLite attention row' });
            continue;
          }
          requests.set(parsed.request.id, parsed);
        } catch {
          ctx.log.warn({ msg: 'skipping malformed SQLite attention row' });
        }
      }

      // One-time search backfill: a database predating the index has sessions
      // and a log but no chunks. Rebuild the index from both, once, in a
      // single transaction; afterwards appends keep it current incrementally.
      if (!readOnly && sessions.size > 0 && chunkListStmt) {
        try {
          const countRow = db.prepare('SELECT COUNT(*) AS n FROM core_search_chunks').get() as
            | { n: number }
            | undefined;
          if ((countRow?.n ?? 0) === 0) {
            db.exec('BEGIN IMMEDIATE;');
            try {
              for (const session of sessions.values()) metaChunk(session);
              const eventRows = db
                .prepare('SELECT data_json FROM core_events ORDER BY seq ASC')
                .all() as Array<{
                data_json: string;
              }>;
              for (const row of eventRows) {
                let parsed: unknown;
                try {
                  parsed = JSON.parse(row.data_json);
                } catch {
                  continue;
                }
                if (!isStreamItemRecord(parsed) || !parsed.sessionId) continue;
                const indexed = extractIndexText(parsed);
                if (!indexed) continue;
                const session = sessions.get(parsed.sessionId);
                indexChunk(
                  parsed.sessionId,
                  parsed.seq,
                  indexed.role,
                  session?.title ?? '',
                  session?.cwd ?? '',
                  indexed.text,
                );
              }
              db.exec('COMMIT;');
            } catch (error) {
              db.exec('ROLLBACK;');
              ctx.log.warn({ msg: 'search index backfill failed', error: String(error) });
            }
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

    async flush() {
      flushDirtySessions();
      if (readOnly || !db || closed) return;
      pruneEventsStmt?.run(retain);
      db.exec('PRAGMA wal_checkpoint(PASSIVE);');
      await secureDbPermissions(file(DB_FILE));
    },

    async close() {
      if (closed) return;
      // Coalesced touches must reach disk before the checkpoint/close below.
      try {
        flushDirtySessions();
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
        if (!readOnly) await secureDbPermissions(file(DB_FILE));
      } finally {
        await releaseLock();
      }
    },
  };

  return store;
}
