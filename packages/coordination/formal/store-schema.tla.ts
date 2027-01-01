/**
 * DIRECT (pure plan seam) — exercises `packages/coordination/src/store/schema-plan.ts`
 * (`COORD_SCHEMA_SQL`, `PARTICIPANT_SESSION_DEDUPE_SQL`, `COORD_SCHEMA_STEPS`),
 * which `packages/coordination/src/store/schema.ts` executes in order through
 * `db.exec` / platform `ensureColumn`. `schema.ts` itself loads
 * `@dirijen/platform/fs` (`node:readline` transitively), so its executor loop
 * and best-effort sidecar chmod are excluded; the schema DDL/migration
 * contract it applies is verified directly here.
 *
 * State: `aspect` selects one schema contract aspect.
 * Actions: `chooseAspect`.
 * Bounds: 5 aspects.
 * Properties: every table/index creation is `IF NOT EXISTS`; no destructive
 * DROP/TRUNCATE/DELETE is emitted except the intentional duplicate-session
 * cleanup UPDATE that only nulls older `session_id` values; every canonical
 * table/column/index spec is represented once, additive migration columns
 * derive from `COORD_SCHEMA_TABLES` with non-empty definitions, never
 * appear in the base DDL, and run after the base schema; the dedupe update
 * runs after the new `idempotency_key` column exists and before the unique
 * `session_id` index; all unique indexes are partial (`WHERE ... IS NOT
 * NULL`); the plan is structurally idempotent on replay.
 * Exclusions: SQLite engine parsing/execution, `ensureColumn` platform
 * implementation (modeled in platform `sql.tla.ts`), `chmodDbBestEffort`
 * filesystem best-effort failures, `openCoordStore` PRAGMA/lifecycle wiring
 * (`store-lifecycle.tla.ts`).
 * @covers packages/coordination/src/store/schema.ts packages/coordination/src/store/schema-plan.ts
 */
import {
  COORD_LEGACY_ADDITIVE_COLUMNS,
  COORD_SCHEMA_INDEXES,
  COORD_SCHEMA_SQL,
  COORD_SCHEMA_STEPS,
  COORD_SCHEMA_TABLES,
  type CoordSchemaStep,
  PARTICIPANT_SESSION_DEDUPE_SQL,
} from '../src/store/schema-plan.ts';

type Aspect = 'tables' | 'safety' | 'columns' | 'ordering' | 'unique_indexes';

let aspect: Aspect = 'tables';

export const chooseAspect = (next: Aspect) => {
  aspect = next;
};

const sqlSteps = (): readonly string[] => {
  const result: string[] = [];
  for (const step of COORD_SCHEMA_STEPS) {
    if (step.kind === 'sql') result.push(step.sql);
  }
  return result;
};

const columnSteps = (): readonly CoordSchemaStep[] => {
  const result: CoordSchemaStep[] = [];
  for (const step of COORD_SCHEMA_STEPS) {
    if (step.kind === 'column') result.push(step);
  }
  return result;
};

const has = (needle: string): boolean => COORD_SCHEMA_SQL.includes(needle);

const indexOfSql = (needle: string): number => {
  let index = 0;
  for (const step of COORD_SCHEMA_STEPS) {
    if (step.kind === 'sql' && step.sql.includes(needle)) return index;
    index += 1;
  }
  return -1;
};

const indexOfColumn = (table: string, column: string): number => {
  let index = 0;
  for (const step of COORD_SCHEMA_STEPS) {
    if (step.kind === 'column' && step.table === table && step.column === column) return index;
    index += 1;
  }
  return -1;
};

const declaredTablesAreIdempotent = () =>
  COORD_SCHEMA_TABLES.length === 11 &&
  COORD_SCHEMA_INDEXES.length === 22 &&
  COORD_SCHEMA_TABLES.every((table) => has(`CREATE TABLE IF NOT EXISTS ${table.name}`)) &&
  COORD_SCHEMA_INDEXES.every(
    (index) =>
      has(`CREATE ${index.unique === true ? 'UNIQUE ' : ''}INDEX IF NOT EXISTS ${index.name}`) ||
      indexOfSql(index.name) >= 0,
  ) &&
  has('CREATE TABLE IF NOT EXISTS coord_runs') &&
  has('CREATE TABLE IF NOT EXISTS coord_participants') &&
  has('CREATE TABLE IF NOT EXISTS coord_messages') &&
  has('CREATE TABLE IF NOT EXISTS coord_events') &&
  has('CREATE TABLE IF NOT EXISTS coord_leases') &&
  has('CREATE TABLE IF NOT EXISTS coord_workspaces') &&
  has('CREATE TABLE IF NOT EXISTS coord_catalog') &&
  has('CREATE TABLE IF NOT EXISTS coord_state') &&
  has('CREATE TABLE IF NOT EXISTS coord_budgets') &&
  has('CREATE TABLE IF NOT EXISTS coord_usage_cursors') &&
  has('CREATE TABLE IF NOT EXISTS coord_delegations') &&
  has('CREATE INDEX IF NOT EXISTS idx_coord_runs_cwd') &&
  has('CREATE INDEX IF NOT EXISTS idx_coord_participants_root') &&
  has('CREATE INDEX IF NOT EXISTS idx_coord_messages_to') &&
  has('CREATE INDEX IF NOT EXISTS idx_coord_events_type_seq') &&
  has('CREATE INDEX IF NOT EXISTS idx_coord_leases_subject') &&
  has('CREATE INDEX IF NOT EXISTS idx_coord_workspaces_participant') &&
  has('CREATE INDEX IF NOT EXISTS idx_coord_catalog_cost') &&
  has('CREATE INDEX IF NOT EXISTS idx_coord_state_root') &&
  has('CREATE INDEX IF NOT EXISTS idx_coord_delegations_source') &&
  has('CREATE INDEX IF NOT EXISTS idx_coord_delegations_target');

const sqlStepsAreNonDestructive = () => {
  if (/DROP\s+(?:TABLE|INDEX|VIEW)|TRUNCATE/i.test(PARTICIPANT_SESSION_DEDUPE_SQL)) return false;
  for (const statement of sqlSteps()) {
    if (/DROP\s+(?:TABLE|INDEX|VIEW)|TRUNCATE/i.test(statement)) return false;
    if (statement !== PARTICIPANT_SESSION_DEDUPE_SQL && /DELETE\s+FROM/i.test(statement)) return false;
  }
  return /UPDATE coord_participants[\s\S]*SET session_id = NULL[\s\S]*WHERE session_id IS NOT NULL[\s\S]*rowid NOT IN[\s\S]*SELECT MAX\(rowid\) FROM coord_participants WHERE session_id IS NOT NULL GROUP BY session_id/i.test(
    PARTICIPANT_SESSION_DEDUPE_SQL,
  );
};

const expectedColumns: readonly (readonly [string, string, string])[] = [
  // NULL for a run no agent opened, so older rows keep reading as they did.
  ['coord_runs', 'creator_session_id', 'TEXT'],
  ['coord_participants', 'queued_brief_json', 'TEXT'],
  ['coord_participants', 'idempotency_key', 'TEXT'],
  ['coord_messages', 'idempotency_key', 'TEXT'],
  // Delivery tracking: NULL `delivery_state` means inbox-only, so old rows are never replayed.
  ['coord_messages', 'delivery_state', 'TEXT'],
  ['coord_messages', 'delivery_attempts', 'INTEGER NOT NULL DEFAULT 0'],
  ['coord_messages', 'next_attempt_at', 'INTEGER'],
  ['coord_messages', 'delivered_at', 'INTEGER'],
  ['coord_workspaces', 'seeded_skill_path', 'TEXT'],
  ['coord_workspaces', 'port', 'INTEGER'],
  ['coord_workspaces', 'provisioned_json', 'TEXT'],
];

const columnsAreAdditiveAndComplete = () => {
  const actual = columnSteps();
  if (actual.length !== expectedColumns.length) return false;
  if (COORD_LEGACY_ADDITIVE_COLUMNS.length !== expectedColumns.length) return false;
  let index = 0;
  for (const step of actual) {
    if (step.kind !== 'column') return false;
    const expected = expectedColumns[index];
    if (expected === undefined || step.table !== expected[0] || step.column !== expected[1]) return false;
    if (step.definition !== expected[2]) return false;
    if (COORD_SCHEMA_SQL.includes(step.column)) return false;
    if (indexOfSql('CREATE TABLE IF NOT EXISTS') < 0) return false;
    if (indexOfColumn(step.table, step.column) <= indexOfSql('CREATE TABLE IF NOT EXISTS')) return false;
    index += 1;
  }
  return true;
};

const orderingIsSafe = () => {
  const base = indexOfSql('CREATE TABLE IF NOT EXISTS coord_participants');
  const idKeyColumn = indexOfColumn('coord_participants', 'idempotency_key');
  const dedupe = indexOfSql('UPDATE coord_participants');
  const sessionIndex = indexOfSql('idx_coord_participants_session_unique');
  const rootNameIndex = indexOfSql('idx_coord_participants_root_name');
  return (
    base >= 0 && idKeyColumn > base && dedupe > idKeyColumn && rootNameIndex > dedupe && sessionIndex > dedupe
  );
};

const uniqueIndexesArePartial = () => {
  const partial: readonly string[] = [
    'idx_coord_participants_root_name',
    'idx_coord_participants_session_unique',
    'idx_coord_participants_idempotency',
    'idx_coord_messages_idempotency',
  ];
  let found = 0;
  for (const statement of sqlSteps()) {
    if (!/CREATE UNIQUE INDEX/i.test(statement)) continue;
    if (!/IF NOT EXISTS/i.test(statement)) return false;
    if (!/WHERE[\s\S]*IS NOT NULL/i.test(statement)) return false;
    found += 1;
  }
  for (const name of partial) {
    if (indexOfSql(name) < 0) return false;
  }
  return found === partial.length;
};

const replayIsIdempotent = () => {
  for (const statement of sqlSteps()) {
    if (/^CREATE TABLE/i.test(statement.trim()) && !/CREATE TABLE IF NOT EXISTS/i.test(statement)) {
      return false;
    }
    if (/^CREATE (?:UNIQUE )?INDEX/i.test(statement.trim()) && !/IF NOT EXISTS/i.test(statement)) {
      return false;
    }
  }
  return true;
};

export const schemaContractHolds = () => {
  if (aspect === 'tables') return declaredTablesAreIdempotent();
  if (aspect === 'safety') return sqlStepsAreNonDestructive();
  if (aspect === 'columns') return columnsAreAdditiveAndComplete();
  if (aspect === 'ordering') return orderingIsSafe();
  return uniqueIndexesArePartial();
};

export const schemaReplayIsIdempotent = () => replayIsIdempotent();

export const dedupeOnlyClearsDuplicateSessionIds = () =>
  /SET session_id = NULL/.test(PARTICIPANT_SESSION_DEDUPE_SQL) &&
  !/DELETE|DROP|TRUNCATE/i.test(PARTICIPANT_SESSION_DEDUPE_SQL) &&
  /SELECT MAX\(rowid\)/.test(PARTICIPANT_SESSION_DEDUPE_SQL);
