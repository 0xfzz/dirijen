/**
 * Canonical coordination schema table specs plus generated DDL/migration plan.
 *
 * `COORD_SCHEMA_SQL` (fresh databases) and `COORD_SCHEMA_STEPS` (existing
 * databases) are both derived from the table/index specs below, so a fresh
 * schema and an upgraded schema cannot drift. Split from `schema.ts` so the
 * plan stays free of runtime filesystem imports and can be model-checked.
 */

export interface CoordColumnSpec {
  readonly name: string;
  readonly definition: string;
  /** Column added by `ensureColumn` for databases predating the canonical schema. */
  readonly addedByMigration?: boolean;
}

export interface CoordTableSpec {
  readonly name: string;
  readonly columns: readonly CoordColumnSpec[];
  readonly tableConstraints?: readonly string[];
}

export interface CoordIndexSpec {
  readonly name: string;
  readonly table: string;
  readonly columns: string;
  readonly unique?: boolean;
  readonly where?: string;
  /** `base` indexes are part of the fresh DDL; `post` indexes follow dedupe migrations. */
  readonly phase: 'base' | 'post';
}

const col = (name: string, definition: string, addedByMigration = false): CoordColumnSpec => ({
  name,
  definition,
  ...(addedByMigration ? { addedByMigration: true } : {}),
});

export const COORD_SCHEMA_TABLES: readonly CoordTableSpec[] = [
  {
    name: 'coord_runs',
    columns: [
      col('id', 'TEXT PRIMARY KEY'),
      col('origin_session_id', 'TEXT'),
      col('cwd', 'TEXT NOT NULL'),
      col('kind', 'TEXT'),
      col('title', 'TEXT'),
      col('state', 'TEXT NOT NULL'),
      col('meta_json', 'TEXT'),
      col('deadline_at', 'INTEGER'),
      col('created_at', 'INTEGER NOT NULL'),
      col('updated_at', 'INTEGER NOT NULL'),
      col('creator_session_id', 'TEXT', true),
    ],
  },
  {
    name: 'coord_participants',
    columns: [
      col('id', 'TEXT PRIMARY KEY'),
      col('address', 'TEXT NOT NULL UNIQUE'),
      col('root_id', 'TEXT NOT NULL'),
      col('parent_id', 'TEXT'),
      col('session_id', 'TEXT'),
      col('role', 'TEXT NOT NULL'),
      col('name', 'TEXT'),
      col('profile_id', 'TEXT'),
      col('adapter_id', 'TEXT'),
      col('model', 'TEXT'),
      col('cost_tier', 'TEXT'),
      col('cwd', 'TEXT NOT NULL'),
      col('depth', 'INTEGER NOT NULL'),
      col('state', 'TEXT NOT NULL'),
      col('data_json', 'TEXT NOT NULL'),
      col('created_at', 'INTEGER NOT NULL'),
      col('updated_at', 'INTEGER NOT NULL'),
      col('queued_brief_json', 'TEXT', true),
      col('idempotency_key', 'TEXT', true),
    ],
  },
  {
    name: 'coord_messages',
    columns: [
      col('seq', 'INTEGER PRIMARY KEY AUTOINCREMENT'),
      col('id', 'TEXT NOT NULL UNIQUE'),
      col('root_id', 'TEXT'),
      col('from_address', 'TEXT NOT NULL'),
      col('to_address', 'TEXT NOT NULL'),
      col('thread_id', 'TEXT'),
      col('reply_to_id', 'TEXT'),
      col('kind', 'TEXT NOT NULL'),
      col('status', 'TEXT NOT NULL'),
      col('body', 'TEXT NOT NULL'),
      col('options_json', 'TEXT'),
      col('answer', 'TEXT'),
      col('meta_json', 'TEXT'),
      col('created_at', 'INTEGER NOT NULL'),
      col('resolved_at', 'INTEGER'),
      col('idempotency_key', 'TEXT', true),
      // Delivery tracking; NULL delivery_state means inbox-only (never woken).
      col('delivery_state', 'TEXT', true),
      col('delivery_attempts', 'INTEGER NOT NULL DEFAULT 0', true),
      col('next_attempt_at', 'INTEGER', true),
      col('delivered_at', 'INTEGER', true),
    ],
  },
  {
    name: 'coord_events',
    columns: [
      col('seq', 'INTEGER PRIMARY KEY AUTOINCREMENT'),
      col('type', 'TEXT NOT NULL'),
      col('root_id', 'TEXT'),
      col('subject_id', 'TEXT'),
      col('data_json', 'TEXT NOT NULL'),
      col('ts', 'INTEGER NOT NULL'),
    ],
  },
  {
    name: 'coord_leases',
    columns: [
      col('id', 'TEXT PRIMARY KEY'),
      col('subject_id', 'TEXT NOT NULL'),
      col('kind', 'TEXT NOT NULL'),
      col('root_id', 'TEXT NOT NULL'),
      col('parent_id', 'TEXT'),
      col('depth', 'INTEGER NOT NULL'),
      col('token_sha256', 'TEXT NOT NULL UNIQUE'),
      col('scopes_json', 'TEXT NOT NULL'),
      col('caps_json', 'TEXT NOT NULL'),
      col('issued_at', 'INTEGER NOT NULL'),
      col('expires_at', 'INTEGER'),
      col('revoked_at', 'INTEGER'),
    ],
  },
  {
    name: 'coord_workspaces',
    columns: [
      col('id', 'TEXT PRIMARY KEY'),
      col('participant_id', 'TEXT NOT NULL'),
      col('root_cwd', 'TEXT NOT NULL'),
      col('worktree_path', 'TEXT NOT NULL'),
      col('branch', 'TEXT NOT NULL'),
      col('base_commit', 'TEXT NOT NULL'),
      col('created_at', 'INTEGER NOT NULL'),
      col('integrated_at', 'INTEGER'),
      col('seeded_skill_path', 'TEXT', true),
      col('port', 'INTEGER', true),
      col('provisioned_json', 'TEXT', true),
    ],
  },
  {
    name: 'coord_catalog',
    columns: [
      col('id', 'TEXT PRIMARY KEY'),
      col('title', 'TEXT NOT NULL'),
      col('adapter_id', 'TEXT NOT NULL'),
      col('model', 'TEXT'),
      col('cost_tier', 'TEXT NOT NULL'),
      col('capabilities_json', 'TEXT NOT NULL'),
      col('good_for', 'TEXT NOT NULL'),
      col('avoid_for', 'TEXT'),
      col('effort', 'TEXT'),
      col('permission_mode', 'TEXT'),
      col('priority', 'INTEGER NOT NULL DEFAULT 0'),
      col('enabled', 'INTEGER NOT NULL DEFAULT 1'),
      col('updated_at', 'INTEGER NOT NULL'),
    ],
  },
  {
    name: 'coord_state',
    columns: [
      col('root_id', 'TEXT NOT NULL'),
      col('key', 'TEXT NOT NULL'),
      col('value_json', 'TEXT NOT NULL'),
      col('version', 'INTEGER NOT NULL'),
      col('updated_by', 'TEXT NOT NULL'),
      col('updated_at', 'INTEGER NOT NULL'),
    ],
    tableConstraints: ['PRIMARY KEY (root_id, key)'],
  },
  {
    name: 'coord_budgets',
    columns: [col('root_id', 'TEXT PRIMARY KEY'), col('data_json', 'TEXT NOT NULL')],
  },
  {
    name: 'coord_usage_cursors',
    columns: [col('session_id', 'TEXT PRIMARY KEY'), col('data_json', 'TEXT NOT NULL')],
  },
  {
    name: 'coord_delegations',
    columns: [
      col('id', 'TEXT PRIMARY KEY'),
      col('source_session_id', 'TEXT NOT NULL'),
      col('target_session_id', 'TEXT NOT NULL'),
      col('client_request_id', 'TEXT NOT NULL UNIQUE'),
      col('brief', 'TEXT NOT NULL'),
      col('include_context', 'INTEGER NOT NULL DEFAULT 0'),
      col('state', 'TEXT NOT NULL'),
      col('turn_id', 'TEXT'),
      col('turn_seq', 'INTEGER'),
      col('result_summary', 'TEXT'),
      col('result_clipped', 'INTEGER NOT NULL DEFAULT 0'),
      col('error', 'TEXT'),
      col('consumed_at', 'INTEGER'),
      col('created_at', 'INTEGER NOT NULL'),
      col('updated_at', 'INTEGER NOT NULL'),
    ],
  },
];

export const COORD_SCHEMA_INDEXES: readonly CoordIndexSpec[] = [
  {
    name: 'idx_coord_delegations_source',
    table: 'coord_delegations',
    columns: 'source_session_id, created_at ASC',
    phase: 'base',
  },
  {
    name: 'idx_coord_delegations_target',
    table: 'coord_delegations',
    columns: 'target_session_id, state',
    phase: 'base',
  },
  { name: 'idx_coord_runs_cwd', table: 'coord_runs', columns: 'cwd, created_at DESC', phase: 'base' },
  {
    name: 'idx_coord_participants_root',
    table: 'coord_participants',
    columns: 'root_id, created_at ASC',
    phase: 'base',
  },
  {
    name: 'idx_coord_participants_parent',
    table: 'coord_participants',
    columns: 'parent_id',
    phase: 'base',
  },
  {
    name: 'idx_coord_participants_session',
    table: 'coord_participants',
    columns: 'session_id',
    phase: 'base',
  },
  {
    name: 'idx_coord_messages_to',
    table: 'coord_messages',
    columns: 'to_address, status, seq ASC',
    phase: 'base',
  },
  {
    name: 'idx_coord_messages_thread',
    table: 'coord_messages',
    columns: 'thread_id, seq ASC',
    phase: 'base',
  },
  {
    name: 'idx_coord_events_type_seq',
    table: 'coord_events',
    columns: 'type, seq ASC',
    phase: 'base',
  },
  {
    name: 'idx_coord_events_subject_seq',
    table: 'coord_events',
    columns: 'subject_id, seq ASC',
    phase: 'base',
  },
  { name: 'idx_coord_leases_subject', table: 'coord_leases', columns: 'subject_id', phase: 'base' },
  {
    name: 'idx_coord_workspaces_participant',
    table: 'coord_workspaces',
    columns: 'participant_id',
    phase: 'base',
  },
  {
    name: 'idx_coord_catalog_cost',
    table: 'coord_catalog',
    columns: 'enabled, cost_tier, priority DESC',
    phase: 'base',
  },
  {
    name: 'idx_coord_catalog_adapter_model',
    table: 'coord_catalog',
    columns: 'adapter_id, model',
    phase: 'base',
  },
  { name: 'idx_coord_state_root', table: 'coord_state', columns: 'root_id, updated_at DESC', phase: 'base' },
  {
    name: 'idx_coord_participants_root_name',
    table: 'coord_participants',
    columns: 'root_id, name',
    unique: true,
    where: 'name IS NOT NULL',
    phase: 'post',
  },
  {
    name: 'idx_coord_participants_session_unique',
    table: 'coord_participants',
    columns: 'session_id',
    unique: true,
    where: 'session_id IS NOT NULL',
    phase: 'post',
  },
  {
    name: 'idx_coord_participants_idempotency',
    table: 'coord_participants',
    columns: 'root_id, idempotency_key',
    unique: true,
    where: 'idempotency_key IS NOT NULL',
    phase: 'post',
  },
  {
    name: 'idx_coord_messages_root',
    table: 'coord_messages',
    columns: 'root_id, seq ASC',
    phase: 'post',
  },
  {
    name: 'idx_coord_messages_idempotency',
    table: 'coord_messages',
    columns: 'root_id, idempotency_key',
    unique: true,
    where: 'idempotency_key IS NOT NULL',
    phase: 'post',
  },
  {
    name: 'idx_coord_messages_delivery',
    table: 'coord_messages',
    columns: 'delivery_state, to_address, seq ASC',
    where: 'delivery_state IS NOT NULL',
    phase: 'post',
  },
  {
    name: 'idx_coord_events_root_seq',
    table: 'coord_events',
    columns: 'root_id, seq ASC',
    phase: 'post',
  },
];

/**
 * Additive columns applied with `ensureColumn` (derived from `addedByMigration`
 * columns in `COORD_SCHEMA_TABLES`; never repeated in the base DDL).
 */
export const COORD_LEGACY_ADDITIVE_COLUMNS: readonly (readonly [string, string])[] =
  COORD_SCHEMA_TABLES.flatMap((table) =>
    table.columns
      .filter((column) => column.addedByMigration === true)
      .map((column) => [table.name, column.name] as const),
  );

function columnDefinition(table: string, column: string): string {
  const spec = COORD_SCHEMA_TABLES.find((candidate) => candidate.name === table);
  const found = spec?.columns.find((candidate) => candidate.name === column);
  if (found === undefined) {
    throw new Error(`coordination schema references unknown column ${table}.${column}`);
  }
  return found.definition;
}

function renderIndex(index: CoordIndexSpec): string {
  const unique = index.unique === true ? 'UNIQUE ' : '';
  const where = index.where !== undefined ? ` WHERE ${index.where}` : '';
  return `CREATE ${unique}INDEX IF NOT EXISTS ${index.name} ON ${index.table}(${index.columns})${where};`;
}

function renderSchemaSql(): string {
  const blocks = COORD_SCHEMA_TABLES.map((table) => {
    const lines = table.columns
      .filter((column) => column.addedByMigration !== true)
      .map((column) => `  ${column.name} ${column.definition}`);
    if (table.tableConstraints !== undefined)
      lines.push(...table.tableConstraints.map((line) => `  ${line}`));
    return `CREATE TABLE IF NOT EXISTS ${table.name} (\n${lines.join(',\n')}\n);`;
  });
  for (const index of COORD_SCHEMA_INDEXES) {
    if (index.phase === 'base') blocks.push(renderIndex(index));
  }
  return `${blocks.join('\n')}\n`;
}

export const COORD_SCHEMA_SQL = renderSchemaSql();

export type CoordSchemaStep =
  | { readonly kind: 'sql'; readonly sql: string }
  | { readonly kind: 'column'; readonly table: string; readonly column: string; readonly definition: string };

const sql = (statement: string): CoordSchemaStep => ({ kind: 'sql', sql: statement });
const column = (table: string, columnName: string): CoordSchemaStep => ({
  kind: 'column',
  table,
  column: columnName,
  definition: columnDefinition(table, columnName),
});

export const PARTICIPANT_SESSION_DEDUPE_SQL = `UPDATE coord_participants
     SET session_id = NULL
     WHERE session_id IS NOT NULL
       AND rowid NOT IN (
         SELECT MAX(rowid) FROM coord_participants WHERE session_id IS NOT NULL GROUP BY session_id
       )`;

/** Ordered additive migration steps; every DDL is idempotent and never drops data. */
export const COORD_SCHEMA_STEPS: readonly CoordSchemaStep[] = [
  sql(COORD_SCHEMA_SQL),
  ...COORD_LEGACY_ADDITIVE_COLUMNS.map(([table, columnName]) => column(table, columnName)),
  sql(PARTICIPANT_SESSION_DEDUPE_SQL),
  ...COORD_SCHEMA_INDEXES.filter((index) => index.phase === 'post').map((index) => sql(renderIndex(index))),
];
