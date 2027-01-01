/**
 * One-time removal of the message copies an older index kept in SQLite.
 *
 * Nothing is deleted before a backup of the database exists. A session's rows
 * are removed only after its harness transcript was read and compared; what the
 * transcript lacks moves to `core_kept_messages` in the same transaction.
 */
import { releaseMemory, type SqlDatabase } from '@dirijen/platform';
import type { AdapterCtx, Message, Session } from '@dirijen/protocol';
import { STORE_SQL } from './queries.ts';
import type { StoredRow } from './search-text.ts';
import { type StoreDatabase, tableNames } from './statements.ts';
import { packText } from './stored-text.ts';
import { missingFromTranscript } from './transcript-compare.ts';

/** `unsupported`: this session never can be read back. `undefined`: not now. */
export type CleanupTranscript = Message[] | 'unsupported' | undefined;

export type LoadCleanupTranscript = (session: Session) => Promise<CleanupTranscript>;

export interface CleanupReport {
  /** Sessions whose old rows were removed. */
  cleaned: number;
  /** Rows the harness lacked, now kept by Dirijen. */
  kept: number;
  /** Sessions left untouched because their transcript could not be read. */
  unreadable: number;
  backup?: string;
}

export interface TranscriptCleanupDeps {
  readonly ctx: Pick<AdapterCtx, 'fs' | 'log'>;
  readonly database: StoreDatabase;
  readonly dbPath: string;
  readonly sessions: ReadonlyMap<string, Session>;
  readonly load: LoadCleanupTranscript;
  readonly isClosed: () => boolean;
  /** Re-index, used if the old index held a row the old row table lacked. */
  readonly reindex: () => void;
}

const BACKUP_KEY = 'transcript_cleanup_backup';
/** Free pages worth a `VACUUM`; deleting rows alone does not shrink the file. */
const VACUUM_FREE_PAGES = 256;

function transaction(db: SqlDatabase, run: () => void): void {
  db.exec('BEGIN IMMEDIATE;');
  try {
    run();
    db.exec('COMMIT;');
  } catch (error) {
    db.exec('ROLLBACK;');
    throw error;
  }
}

/** A consistent copy, renamed into place so a partial one is never trusted. */
async function ensureBackup(deps: TranscriptCleanupDeps, db: SqlDatabase): Promise<string> {
  const { ctx, database, dbPath } = deps;
  const known = database.statements.metaGet?.get(BACKUP_KEY) as { value?: string } | null | undefined;
  if (known?.value !== undefined && (await ctx.fs.exists(known.value))) return known.value;

  let target = `${dbPath}.backup`;
  for (let n = 2; await ctx.fs.exists(target); n += 1) target = `${dbPath}.backup-${n}`;
  const partial = `${target}.partial`;
  await ctx.fs.rm(partial, { force: true });
  db.exec(`VACUUM INTO '${partial.replaceAll("'", "''")}';`);
  await ctx.fs.chmodIfExists(partial, 0o600);
  await ctx.fs.rename(partial, target);
  database.statements.metaSet?.run(BACKUP_KEY, target);
  return target;
}

/** The old index repeats the old rows. Keep any row only it has, then drop it. */
function dropOldIndex(deps: TranscriptCleanupDeps, db: SqlDatabase): void {
  const tables = tableNames(db);
  if (!tables.has('core_session_search')) return;
  let recovered = 0;
  transaction(db, () => {
    if (tables.has('core_search_chunks')) {
      recovered = Number(
        db
          .prepare(
            'INSERT OR IGNORE INTO core_search_chunks (session_id, seq, role, content) SELECT session_id, seq, role, body FROM core_session_search',
          )
          .run().changes,
      );
    }
    deps.database.statements.legacyWordsDeleteSession = null;
    db.exec('DROP TABLE core_session_search;');
  });
  if (recovered > 0) deps.reindex();
}

function keep(deps: TranscriptCleanupDeps, rows: readonly StoredRow[]): void {
  for (const row of rows) {
    deps.database.statements.keptUpsert?.run(
      row.session_id,
      row.seq,
      row.role,
      row.block_type,
      packText(row.content),
    );
  }
}

/** Rows that need a home: the meta line is rebuilt from the session itself. */
function rowsToAccountFor(deps: TranscriptCleanupDeps, sessionId: string): StoredRow[] {
  const title = deps.sessions.get(sessionId)?.title;
  const rows = (deps.database.statements.legacySession?.all(sessionId) ?? []) as StoredRow[];
  return rows.filter((row) => row.seq !== 0 && !(row.role === 'session' && row.content === title));
}

async function cleanSession(
  deps: TranscriptCleanupDeps,
  db: SqlDatabase,
  sessionId: string,
  report: CleanupReport,
): Promise<void> {
  const session = deps.sessions.get(sessionId);
  const needed = rowsToAccountFor(deps, sessionId).length > 0;
  // A row set whose session is gone has no transcript to compare with.
  const transcript = needed && session !== undefined ? await deps.load(session) : 'unsupported';
  if (deps.isClosed()) return;
  if (transcript === undefined) {
    report.unreadable += 1;
    return;
  }
  // Read again: the session may have been deleted while its transcript loaded.
  const rows = rowsToAccountFor(deps, sessionId);
  let missing = rows;
  if (transcript !== 'unsupported') missing = missingFromTranscript(rows, transcript);
  transaction(db, () => {
    keep(deps, missing);
    deps.database.statements.legacyDeleteSession?.run(sessionId);
  });
  report.cleaned += 1;
  report.kept += missing.length;
  // A long transcript is hundreds of megabytes of objects: free it before the next.
  releaseMemory();
}

function dropOldRowsWhenEmpty(deps: TranscriptCleanupDeps, db: SqlDatabase): void {
  const { statements } = deps.database;
  if (!statements.legacySessionIds || statements.legacySessionIds.all().length > 0) return;
  statements.legacyText = null;
  statements.legacySession = null;
  statements.legacySessionIds = null;
  statements.legacyDeleteSession = null;
  db.exec('DROP TABLE core_search_chunks;');
  db.prepare('DELETE FROM core_meta WHERE key = ?').run(BACKUP_KEY);
}

function shrink(db: SqlDatabase): void {
  const row = db.prepare('PRAGMA freelist_count').get() as { freelist_count?: number } | undefined;
  if ((row?.freelist_count ?? 0) < VACUUM_FREE_PAGES) return;
  db.exec('VACUUM;');
  db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
}

/**
 * Clean every session that can be verified. Safe to run again after a crash or
 * failure: finished sessions have no rows left, the rest are untouched.
 */
export async function runTranscriptCleanup(deps: TranscriptCleanupDeps): Promise<CleanupReport> {
  const report: CleanupReport = { cleaned: 0, kept: 0, unreadable: 0 };
  const db = deps.database.db;
  if (!db || deps.isClosed()) return report;
  const tables = tableNames(db);
  if (!tables.has('core_search_chunks') && !tables.has('core_session_search')) return report;

  report.backup = await ensureBackup(deps, db);
  if (deps.isClosed()) return report;
  dropOldIndex(deps, db);

  const ids = (
    tableNames(db).has('core_search_chunks') ? db.prepare(STORE_SQL.legacySessionIds).all() : []
  ) as Array<{ session_id: string }>;
  for (const { session_id: sessionId } of ids) {
    // One session per turn of the event loop, so requests are served between.
    await new Promise((resolve) => setImmediate(resolve));
    if (deps.isClosed()) return report;
    try {
      await cleanSession(deps, db, sessionId, report);
    } catch (error) {
      report.unreadable += 1;
      deps.ctx.log.warn({ msg: 'transcript cleanup skipped a session', sessionId, error: String(error) });
    }
    if (deps.isClosed()) return report;
  }
  dropOldRowsWhenEmpty(deps, db);
  shrink(db);
  return report;
}
