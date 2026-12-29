/**
 * Prepared statements for the core store. Both read-only and writable opens
 * prepare from the same `STORE_SQL` literals; read-only opens only expose the
 * statements backed by tables that actually exist.
 */
import type { SqlDatabase, SqlStatement, StateDatabase } from '@dirijen/platform';
import { STORE_SQL } from './queries.ts';

export interface StoreStatements {
  upsertSession: SqlStatement | null;
  deleteSession: SqlStatement | null;
  upsertAttention: SqlStatement | null;
  deleteAttentionForSession: SqlStatement | null;
  insertEvent: SqlStatement | null;
  readLog: SqlStatement | null;
  eventSessionIds: SqlStatement | null;
  sessionEventsAfter: SqlStatement | null;
  updateEvent: SqlStatement | null;
  deleteEvent: SqlStatement | null;
  trimSessionEvents: SqlStatement | null;
  trimDeletedSessionEvents: SqlStatement | null;
  search: SqlStatement | null;
  searchInsert: SqlStatement | null;
  searchDeleteChunk: SqlStatement | null;
  searchDeleteSession: SqlStatement | null;
  chunkUpsert: SqlStatement | null;
  chunkDeleteSession: SqlStatement | null;
  chunkList: SqlStatement | null;
  metaGet: SqlStatement | null;
  metaSet: SqlStatement | null;
  clearSearch: SqlStatement | null;
  clearChunks: SqlStatement | null;
}

export interface StoreDatabase {
  db: SqlDatabase | null;
  statements: StoreStatements;
  handle: StateDatabase | null;
}

export function emptyStoreStatements(): StoreStatements {
  return {
    upsertSession: null,
    deleteSession: null,
    upsertAttention: null,
    deleteAttentionForSession: null,
    insertEvent: null,
    readLog: null,
    eventSessionIds: null,
    sessionEventsAfter: null,
    updateEvent: null,
    deleteEvent: null,
    trimSessionEvents: null,
    trimDeletedSessionEvents: null,
    search: null,
    searchInsert: null,
    searchDeleteChunk: null,
    searchDeleteSession: null,
    chunkUpsert: null,
    chunkDeleteSession: null,
    chunkList: null,
    metaGet: null,
    metaSet: null,
    clearSearch: null,
    clearChunks: null,
  };
}

export interface PrepareStoreStatementsOptions {
  readonly readOnly: boolean;
  /** Tables present in a read-only database; ignored for writable opens. */
  readonly existingTables?: ReadonlySet<string>;
}

export function prepareStoreStatements(
  db: SqlDatabase,
  opts: PrepareStoreStatementsOptions,
): StoreStatements {
  if (opts.readOnly) {
    const tables = opts.existingTables ?? new Set<string>();
    return {
      ...emptyStoreStatements(),
      readLog: tables.has('core_events') ? db.prepare(STORE_SQL.readLog) : null,
      metaGet: tables.has('core_meta') ? db.prepare(STORE_SQL.metaGet) : null,
      search: tables.has('core_session_search') ? db.prepare(STORE_SQL.search) : null,
      chunkList: tables.has('core_search_chunks') ? db.prepare(STORE_SQL.chunkList) : null,
    };
  }
  return {
    upsertSession: db.prepare(STORE_SQL.upsertSession),
    deleteSession: db.prepare(STORE_SQL.deleteSession),
    upsertAttention: db.prepare(STORE_SQL.upsertAttention),
    deleteAttentionForSession: db.prepare(STORE_SQL.deleteAttentionForSession),
    insertEvent: db.prepare(STORE_SQL.insertEvent),
    readLog: db.prepare(STORE_SQL.readLog),
    eventSessionIds: db.prepare(STORE_SQL.eventSessionIds),
    sessionEventsAfter: db.prepare(STORE_SQL.sessionEventsAfter),
    updateEvent: db.prepare(STORE_SQL.updateEvent),
    deleteEvent: db.prepare(STORE_SQL.deleteEvent),
    trimSessionEvents: db.prepare(STORE_SQL.trimSessionEvents),
    trimDeletedSessionEvents: db.prepare(STORE_SQL.trimDeletedSessionEvents),
    search: db.prepare(STORE_SQL.search),
    searchInsert: db.prepare(STORE_SQL.searchInsert),
    searchDeleteChunk: db.prepare(STORE_SQL.searchDeleteChunk),
    searchDeleteSession: db.prepare(STORE_SQL.searchDeleteSession),
    chunkUpsert: db.prepare(STORE_SQL.chunkUpsert),
    chunkDeleteSession: db.prepare(STORE_SQL.chunkDeleteSession),
    chunkList: db.prepare(STORE_SQL.chunkList),
    metaGet: db.prepare(STORE_SQL.metaGet),
    metaSet: db.prepare(STORE_SQL.metaSet),
    clearSearch: db.prepare(STORE_SQL.clearSearch),
    clearChunks: db.prepare(STORE_SQL.clearChunks),
  };
}
