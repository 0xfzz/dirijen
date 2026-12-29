/**
 * Store open/load orchestration: schema DDL and legacy migrations, additive
 * column upgrades, permissions/lock, row decoding, and search backfill.
 */
import {
  closeOwnedResources,
  openStateDatabase,
  type SqlDatabase,
  type SqlDriver,
  type StateDatabaseFs,
} from '@dirijen/platform';
import type { AdapterCtx, PendingAttention, RecallStats, Session } from '@dirijen/protocol';
import { migrateLegacyState } from '../store-migrate.ts';
import { CORE_SCHEMA_SQL } from '../store-schema.ts';
import { SEARCH_INDEX_VERSION } from '../store-search.ts';
import { type StateLock, secureDbPermissions } from './lock.ts';
import { STORE_SQL } from './queries.ts';
import { decodeAttentionRows, decodeSessionRows } from './rows.ts';
import { emptyStoreStatements, prepareStoreStatements, type StoreDatabase } from './statements.ts';

export interface StoreLoadState {
  readonly ctx: AdapterCtx;
  readonly dir: string;
  readonly dbPath: string;
  readonly retain: number;
  readonly readOnly: boolean;
  readonly unlocked: boolean;
  readonly sqlDriver?: SqlDriver | undefined;
  readonly stateLock: StateLock;
  readonly database: StoreDatabase;
  readonly sessions: Map<string, Session>;
  readonly requests: Map<string, PendingAttention>;
  readonly rebuildIndex: () => RecallStats;
  /** Trim a log written under an earlier `retain`. */
  readonly trimEvents: () => void;
}

function countRows(db: SqlDatabase, sql: string): number {
  const row = db.prepare(sql).get() as { n?: number } | undefined;
  return row?.n ?? 0;
}

export async function loadStoreState(state: StoreLoadState): Promise<void> {
  const { ctx, database } = state;
  const dbPath = state.dbPath;
  // A second load of a live store must not claim (or later clean up) resources
  // owned by the first successful load.
  if (database.handle !== null || database.db !== null) return;
  let lockAcquired = false;
  let existingTables = new Set<string>();
  // openStateDatabase takes a narrow sync FS for pragma/schema/close chmods;
  // runtime permissions and directory creation stay on the async AdapterCtx
  // FS port (`secureDbPermissions`, ctx.fs.mkdir) so fake-ctx hosts work.
  const stateDbFs: StateDatabaseFs = {
    existsSync: (path) => ctx.fs.existsSync(path),
    chmodSync: () => {
      /* chmod is applied through ctx.fs.chmodIfExists after open/close */
    },
    chmodIfExists: (path, mode) => ctx.fs.chmodIfExists(path, mode),
  };
  const driverOpt = state.sqlDriver !== undefined ? { driver: state.sqlDriver } : {};

  try {
    if (state.readOnly) {
      // No lock, no directory creation, no DDL and no pragmas (the journal is
      // already WAL): a missing database simply reads as empty state, and every
      // statement stays null so searches return [].
      if (!(await ctx.fs.exists(dbPath))) return;
      const handle = openStateDatabase({
        path: dbPath,
        readonly: true,
        ...driverOpt,
        createDirectory: false,
        fs: stateDbFs,
        checkpointOnClose: false,
      });
      database.handle = handle;
      database.db = handle.db;
      existingTables = new Set(
        (handle.db.prepare(STORE_SQL.selectTableNames).all() as Array<{ name: string }>).map(
          (row) => row.name,
        ),
      );
      database.statements = prepareStoreStatements(handle.db, {
        readOnly: true,
        existingTables,
      });
    } else {
      await ctx.fs.mkdir(state.dir);
      if (!state.unlocked) {
        await state.stateLock.acquire();
        lockAcquired = true;
      }
      const handle = openStateDatabase({
        path: dbPath,
        ...driverOpt,
        schemaSql: CORE_SCHEMA_SQL,
        steps: [
          // Additive columns for databases created before Recall 2.0.
          { kind: 'column', table: 'core_search_chunks', column: 'block_type', definition: 'TEXT' },
          {
            kind: 'column',
            table: 'core_search_chunks',
            column: 'source',
            definition: "TEXT NOT NULL DEFAULT 'dirijen-log'",
          },
          // Drop the removed capsule table from pre-existing databases.
          { kind: 'sql', sql: STORE_SQL.dropLegacyHandoff },
        ],
        createDirectory: false,
        fs: stateDbFs,
        checkpointOnClose: false,
      });
      database.handle = handle;
      database.db = handle.db;
      await secureDbPermissions(ctx, dbPath);
      const statements = prepareStoreStatements(handle.db, { readOnly: false });
      database.statements = statements;
      if (
        statements.upsertSession === null ||
        statements.upsertAttention === null ||
        statements.insertEvent === null
      ) {
        throw new Error('writable store statements were not prepared');
      }
      // One-time import from legacy JSON / NDJSON files when SQLite is fresh.
      await migrateLegacyState({
        ctx,
        db: handle.db,
        dir: state.dir,
        retain: state.retain,
        upsertSessionStmt: statements.upsertSession,
        upsertAttentionStmt: statements.upsertAttention,
        insertEventStmt: statements.insertEvent,
      });
      state.trimEvents();
    }

    const db = database.db;
    if (!db) return;

    if (!state.readOnly || existingTables.has('core_sessions')) {
      const sessionRows = db.prepare(STORE_SQL.selectSessionRows).all() as Array<{ data_json: string }>;
      for (const [id, session] of decodeSessionRows(sessionRows, (msg) => ctx.log.warn({ msg }))) {
        state.sessions.set(id, session);
      }
    }

    if (!state.readOnly || existingTables.has('core_attention')) {
      const attentionRows = db.prepare(STORE_SQL.selectAttentionRows).all() as Array<{ data_json: string }>;
      for (const parsed of decodeAttentionRows(attentionRows, (msg) => ctx.log.warn({ msg }))) {
        state.requests.set(parsed.request.id, parsed);
      }
    }

    // Versioned search backfill: rebuild once when the index format/version
    // changes, or when a database predates the index entirely (no chunks).
    if (!state.readOnly && state.sessions.size > 0) {
      try {
        const versionRow = database.statements.metaGet?.get('search_index_version') as
          | { value: string }
          | undefined;
        const version = versionRow ? Number(versionRow.value) : 0;
        const chunks = countRows(db, STORE_SQL.countSearchChunks);
        if (!Number.isFinite(version) || version < SEARCH_INDEX_VERSION || chunks === 0) {
          state.rebuildIndex();
        }
      } catch (error) {
        ctx.log.warn({ msg: 'search index backfill failed', error: String(error) });
      }
    }

    // Refresh planner statistics once at open, after DDL, legacy migration, and
    // any search backfill above. Writable only: read-only opens run no
    // pragmas/DDL, so this sits in load()'s common tail behind the guard.
    if (!state.readOnly) {
      try {
        db.exec('PRAGMA optimize;');
      } catch {
        /* best-effort: never fail the open over statistics */
      }
    }
  } catch (error) {
    const handle = database.handle;
    const db = database.db;
    database.handle = null;
    database.db = null;
    database.statements = emptyStoreStatements();
    state.sessions.clear();
    state.requests.clear();
    await closeOwnedResources(
      [
        {
          name: 'database',
          close: async () => {
            if (handle !== null) await handle.closeAsync();
            else if (db !== null) db.close();
          },
        },
        {
          name: 'owned state lock',
          close: () => (lockAcquired ? state.stateLock.release() : undefined),
        },
      ],
      { firstError: error, label: 'store open and cleanup failed' },
    );
  }
}
