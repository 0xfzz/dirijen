/**
 * DIRECT — exercises the SQLite schema contract in
 * `packages/runtime/src/store-schema.ts` (`CORE_SCHEMA_SQL`).
 *
 * State: `schemaAspect` selects one schema contract aspect.
 * Bounds: 4 aspects.
 * Properties: every table/index creation is idempotent; no destructive DDL is
 * emitted; log/chunk primary keys and FTS5 declaration stay intact; WAL and
 * maintenance PRAGMAs stay configured.
 * Exclusions: SQLite engine parsing/execution (store integration tests), legacy
 * migration ordering (store-migrate model).
 * @covers packages/runtime/src/store-schema.ts
 */
import { CORE_SCHEMA_SQL } from '../src/store-schema.ts';

type SchemaAspect = 'tables' | 'safety' | 'identity' | 'pragmas';

let schemaAspect: SchemaAspect = 'tables';

export const chooseSchemaAspect = (next: SchemaAspect) => {
  schemaAspect = next;
};

const has = (needle: string): boolean => CORE_SCHEMA_SQL.includes(needle);

export const coreSchemaDeclaresIdempotentTables = () =>
  has('CREATE TABLE IF NOT EXISTS core_sessions') &&
  has('CREATE TABLE IF NOT EXISTS core_attention') &&
  has('CREATE TABLE IF NOT EXISTS core_events') &&
  has('CREATE TABLE IF NOT EXISTS core_search_chunks') &&
  has('CREATE VIRTUAL TABLE IF NOT EXISTS core_session_search') &&
  has('CREATE TABLE IF NOT EXISTS core_meta') &&
  has('CREATE INDEX IF NOT EXISTS idx_core_attention_session') &&
  has('CREATE INDEX IF NOT EXISTS idx_core_events_session');

export const coreSchemaNeverDropsData = () =>
  !/DROP\s+(?:TABLE|INDEX|VIEW)|DELETE\s+FROM|TRUNCATE/i.test(CORE_SCHEMA_SQL);

export const coreSchemaKeepsLogAndChunkIdentity = () =>
  /core_events\s*\(\s*seq\s+INTEGER\s+PRIMARY\s+KEY/i.test(CORE_SCHEMA_SQL) &&
  /core_search_chunks[\s\S]*PRIMARY\s+KEY\s*\(\s*session_id\s*,\s*seq\s*\)/i.test(CORE_SCHEMA_SQL) &&
  /core_session_search\s+USING\s+fts5/i.test(CORE_SCHEMA_SQL);

export const coreSchemaSetsWalAndMaintenancePragmas = () =>
  has('PRAGMA journal_mode = WAL') &&
  has('PRAGMA synchronous = NORMAL') &&
  has('PRAGMA busy_timeout = 5000') &&
  has('PRAGMA journal_size_limit') &&
  has('PRAGMA cache_size') &&
  has('PRAGMA mmap_size');

export const selectedSchemaAspectHolds = () => {
  if (schemaAspect === 'tables') return coreSchemaDeclaresIdempotentTables();
  if (schemaAspect === 'safety') return coreSchemaNeverDropsData();
  if (schemaAspect === 'identity') return coreSchemaKeepsLogAndChunkIdentity();
  return coreSchemaSetsWalAndMaintenancePragmas();
};
