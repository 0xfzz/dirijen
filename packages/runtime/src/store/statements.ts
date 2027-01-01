/**
 * Prepared statements for the core store. Both read-only and writable opens
 * prepare from the same `STORE_SQL` literals, and only for tables that exist.
 */
import type { SqlDatabase, SqlStatement, StateDatabase } from '@dirijen/platform';
import { STORE_SQL } from './queries.ts';

type Key = keyof typeof STORE_SQL;

/** Statements needed to write, by the table each one needs. */
const WRITE_STATEMENTS = [
  'upsertSession',
  'deleteSession',
  'upsertAttention',
  'deleteAttentionForSession',
  'insertEvent',
  'eventSessionIds',
  'sessionEventsAfter',
  'updateEvent',
  'deleteEvent',
  'trimSessionEvents',
  'trimDeletedSessionEvents',
  'metaSet',
  'refInsert',
  'refUpdate',
  'refSessionIds',
  'refDeleteSession',
  'wordsInsert',
  'wordsDelete',
  'wordsDeleteSession',
  'keptUpsert',
  'keptDeleteSession',
  'sharedPut',
  'sharedHashes',
  'sharedDelete',
  'sharedReferrers',
] as const satisfies readonly Key[];

const READ_STATEMENTS = {
  readLog: 'core_events',
  metaGet: 'core_meta',
  sharedGet: 'core_shared_values',
  refId: 'core_search_refs',
  refHasMessages: 'core_search_refs',
  search: 'core_search_words',
  keptText: 'core_kept_messages',
  keptSession: 'core_kept_messages',
  keptSessionIds: 'core_kept_messages',
} as const satisfies Partial<Record<Key, string>>;

/** Present only in databases written before the words-only index. */
const LEGACY_STATEMENTS = {
  legacyText: 'core_search_chunks',
  legacySession: 'core_search_chunks',
  legacySessionIds: 'core_search_chunks',
  legacyDeleteSession: 'core_search_chunks',
  legacyWordsDeleteSession: 'core_session_search',
} as const satisfies Partial<Record<Key, string>>;

type StatementName =
  | (typeof WRITE_STATEMENTS)[number]
  | keyof typeof READ_STATEMENTS
  | keyof typeof LEGACY_STATEMENTS;

export type StoreStatements = Record<StatementName, SqlStatement | null>;

export interface StoreDatabase {
  db: SqlDatabase | null;
  statements: StoreStatements;
  handle: StateDatabase | null;
}

export function emptyStoreStatements(): StoreStatements {
  const names = [...WRITE_STATEMENTS, ...Object.keys(READ_STATEMENTS), ...Object.keys(LEGACY_STATEMENTS)];
  return Object.fromEntries(names.map((name) => [name, null])) as StoreStatements;
}

export function tableNames(db: SqlDatabase): Set<string> {
  const rows = db.prepare(STORE_SQL.selectTableNames).all() as Array<{ name: string }>;
  return new Set(rows.map((row) => row.name));
}

export function prepareStoreStatements(
  db: SqlDatabase,
  opts: { readonly readOnly: boolean },
): StoreStatements {
  const statements = emptyStoreStatements();
  const tables = tableNames(db);
  const optional = opts.readOnly ? READ_STATEMENTS : {};
  if (!opts.readOnly) {
    for (const name of [...WRITE_STATEMENTS, ...(Object.keys(READ_STATEMENTS) as StatementName[])]) {
      statements[name] = db.prepare(STORE_SQL[name]);
    }
  }
  for (const [name, table] of Object.entries({ ...optional, ...LEGACY_STATEMENTS })) {
    if (tables.has(table)) statements[name as StatementName] = db.prepare(STORE_SQL[name as Key]);
  }
  return statements;
}
