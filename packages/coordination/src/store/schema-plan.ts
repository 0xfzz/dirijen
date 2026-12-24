/**
 * Pure coordination schema DDL and additive migration plan split from
 * `schema.ts` so the schema contract can be model-checked without `node:fs`.
 */

export const COORD_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS coord_runs (
  id TEXT PRIMARY KEY,
  origin_session_id TEXT,
  cwd TEXT NOT NULL,
  kind TEXT,
  title TEXT,
  state TEXT NOT NULL,
  meta_json TEXT,
  deadline_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_coord_runs_cwd ON coord_runs(cwd, created_at DESC);

CREATE TABLE IF NOT EXISTS coord_participants (
  id TEXT PRIMARY KEY,
  address TEXT NOT NULL UNIQUE,
  root_id TEXT NOT NULL,
  parent_id TEXT,
  session_id TEXT,
  role TEXT NOT NULL,
  name TEXT,
  profile_id TEXT,
  adapter_id TEXT,
  model TEXT,
  cost_tier TEXT,
  cwd TEXT NOT NULL,
  depth INTEGER NOT NULL,
  state TEXT NOT NULL,
  data_json TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_coord_participants_root ON coord_participants(root_id, created_at ASC);
CREATE INDEX IF NOT EXISTS idx_coord_participants_parent ON coord_participants(parent_id);
CREATE INDEX IF NOT EXISTS idx_coord_participants_session ON coord_participants(session_id);

CREATE TABLE IF NOT EXISTS coord_messages (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  root_id TEXT,
  from_address TEXT NOT NULL,
  to_address TEXT NOT NULL,
  thread_id TEXT,
  reply_to_id TEXT,
  kind TEXT NOT NULL,
  status TEXT NOT NULL,
  body TEXT NOT NULL,
  options_json TEXT,
  answer TEXT,
  meta_json TEXT,
  created_at INTEGER NOT NULL,
  resolved_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_coord_messages_to ON coord_messages(to_address, status, seq ASC);
CREATE INDEX IF NOT EXISTS idx_coord_messages_thread ON coord_messages(thread_id, seq ASC);

CREATE TABLE IF NOT EXISTS coord_events (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  type TEXT NOT NULL,
  root_id TEXT,
  subject_id TEXT,
  data_json TEXT NOT NULL,
  ts INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_coord_events_type_seq ON coord_events(type, seq ASC);
CREATE INDEX IF NOT EXISTS idx_coord_events_subject_seq ON coord_events(subject_id, seq ASC);

CREATE TABLE IF NOT EXISTS coord_leases (
  id TEXT PRIMARY KEY,
  subject_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  root_id TEXT NOT NULL,
  parent_id TEXT,
  depth INTEGER NOT NULL,
  token_sha256 TEXT NOT NULL UNIQUE,
  scopes_json TEXT NOT NULL,
  caps_json TEXT NOT NULL,
  issued_at INTEGER NOT NULL,
  expires_at INTEGER,
  revoked_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_coord_leases_subject ON coord_leases(subject_id);

CREATE TABLE IF NOT EXISTS coord_workspaces (
  id TEXT PRIMARY KEY,
  participant_id TEXT NOT NULL,
  root_cwd TEXT NOT NULL,
  worktree_path TEXT NOT NULL,
  branch TEXT NOT NULL,
  base_commit TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  integrated_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_coord_workspaces_participant ON coord_workspaces(participant_id);

CREATE TABLE IF NOT EXISTS coord_catalog (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  adapter_id TEXT NOT NULL,
  model TEXT,
  cost_tier TEXT NOT NULL,
  capabilities_json TEXT NOT NULL,
  good_for TEXT NOT NULL,
  avoid_for TEXT,
  effort TEXT,
  permission_mode TEXT,
  priority INTEGER NOT NULL DEFAULT 0,
  enabled INTEGER NOT NULL DEFAULT 1,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_coord_catalog_cost ON coord_catalog(enabled, cost_tier, priority DESC);
CREATE INDEX IF NOT EXISTS idx_coord_catalog_adapter_model ON coord_catalog(adapter_id, model);

CREATE TABLE IF NOT EXISTS coord_state (
  root_id TEXT NOT NULL,
  key TEXT NOT NULL,
  value_json TEXT NOT NULL,
  version INTEGER NOT NULL,
  updated_by TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (root_id, key)
);
CREATE INDEX IF NOT EXISTS idx_coord_state_root ON coord_state(root_id, updated_at DESC);
`;

export type CoordSchemaStep =
  | { readonly kind: 'sql'; readonly sql: string }
  | { readonly kind: 'column'; readonly table: string; readonly column: string; readonly definition: string };

const sql = (statement: string): CoordSchemaStep => ({ kind: 'sql', sql: statement });
const column = (table: string, columnName: string, definition: string): CoordSchemaStep => ({
  kind: 'column',
  table,
  column: columnName,
  definition,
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
  column('coord_participants', 'name', 'TEXT'),
  column('coord_participants', 'profile_id', 'TEXT'),
  column('coord_participants', 'model', 'TEXT'),
  column('coord_participants', 'cost_tier', 'TEXT'),
  column('coord_participants', 'queued_brief_json', 'TEXT'),
  column('coord_participants', 'idempotency_key', 'TEXT'),
  sql(PARTICIPANT_SESSION_DEDUPE_SQL),
  sql(
    'CREATE UNIQUE INDEX IF NOT EXISTS idx_coord_participants_root_name ON coord_participants(root_id, name) WHERE name IS NOT NULL',
  ),
  sql(
    'CREATE UNIQUE INDEX IF NOT EXISTS idx_coord_participants_session_unique ON coord_participants(session_id) WHERE session_id IS NOT NULL',
  ),
  sql(
    'CREATE UNIQUE INDEX IF NOT EXISTS idx_coord_participants_idempotency ON coord_participants(root_id, idempotency_key) WHERE idempotency_key IS NOT NULL',
  ),
  column('coord_messages', 'root_id', 'TEXT'),
  column('coord_messages', 'meta_json', 'TEXT'),
  column('coord_messages', 'idempotency_key', 'TEXT'),
  sql('CREATE INDEX IF NOT EXISTS idx_coord_messages_root ON coord_messages(root_id, seq ASC)'),
  sql(
    'CREATE UNIQUE INDEX IF NOT EXISTS idx_coord_messages_idempotency ON coord_messages(root_id, idempotency_key) WHERE idempotency_key IS NOT NULL',
  ),
  column('coord_events', 'root_id', 'TEXT'),
  sql('CREATE INDEX IF NOT EXISTS idx_coord_events_root_seq ON coord_events(root_id, seq ASC)'),
  column('coord_workspaces', 'seeded_skill_path', 'TEXT'),
];
