import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applyStateSchema, createDefaultSqlDriver, type SqlDatabase } from '@dirijen/platform';
import { parseCapsParam, parseCostTierParam, parseScopesParam } from '../src/broker/params.ts';
import {
  COST_TIERS,
  CoordError,
  isCostTier,
  type ParticipantId,
  parseCostTier,
  sanitizeSlug,
} from '../src/index.ts';
import { sanitizeSlug as sharedSanitizeSlug } from '../src/participant/shared.ts';
import { parseStateRow } from '../src/store/rows.ts';
import { COORD_SCHEMA_SQL, COORD_SCHEMA_STEPS } from '../src/store/schema-plan.ts';
import { openCoordStore } from '../src/store.ts';

const LEGACY_SCHEMA_SQL = `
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

interface ColumnSnapshot {
  readonly name: string;
  readonly type: string;
  readonly notnull: number;
  readonly dflt_value: unknown;
  readonly pk: number;
}

interface IndexSnapshot {
  readonly name: string;
  readonly unique: boolean;
  readonly origin: string;
  readonly partial: boolean;
  readonly columns: readonly string[];
}

function schemaSnapshot(db: SqlDatabase): Record<string, unknown> {
  const tables = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
    .all() as Array<{ name: string }>;
  const snapshot: Record<string, unknown> = {};
  for (const { name: table } of tables) {
    const columns = (db.prepare(`PRAGMA table_info(${table})`).all() as Array<Record<string, unknown>>).map(
      (row): ColumnSnapshot => ({
        name: String(row['name']),
        type: String(row['type']),
        notnull: Number(row['notnull']),
        dflt_value: row['dflt_value'],
        pk: Number(row['pk']),
      }),
    );
    const indexes = (db.prepare(`PRAGMA index_list(${table})`).all() as Array<Record<string, unknown>>)
      .map((row): IndexSnapshot => {
        const indexName = String(row['name']);
        const indexColumns = (
          db.prepare(`PRAGMA index_info(${indexName})`).all() as Array<Record<string, unknown>>
        ).map((column) => String(column['name']));
        return {
          name: indexName,
          unique: Number(row['unique']) === 1,
          origin: String(row['origin']),
          partial: Number(row['partial']) === 1,
          columns: indexColumns,
        };
      })
      .sort((a, b) => a.name.localeCompare(b.name));
    snapshot[table] = { columns, indexes };
  }
  return snapshot;
}

test('schema-plan: fresh database schema equals legacy-migrated database schema', () => {
  const driver = createDefaultSqlDriver();
  const fresh = driver.open(':memory:');
  const migrated = driver.open(':memory:');
  try {
    applyStateSchema(fresh, COORD_SCHEMA_SQL, COORD_SCHEMA_STEPS);
    migrated.exec(LEGACY_SCHEMA_SQL);
    // Seed duplicate session ids to prove the dedupe migration precedes the
    // unique session index on upgraded databases.
    migrated
      .prepare(
        `INSERT INTO coord_participants
          (id, address, root_id, session_id, role, cwd, depth, state, data_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run('p_old', 'agent:p_old', 'r1', 'sess_dup', 'worker', '/work', 1, 'running', '{}', 1, 1);
    migrated
      .prepare(
        `INSERT INTO coord_participants
          (id, address, root_id, session_id, role, cwd, depth, state, data_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run('p_new', 'agent:p_new', 'r1', 'sess_dup', 'worker', '/work', 1, 'running', '{}', 2, 2);
    applyStateSchema(migrated, COORD_SCHEMA_SQL, COORD_SCHEMA_STEPS);

    assert.deepEqual(schemaSnapshot(fresh), schemaSnapshot(migrated));
    const rows = migrated
      .prepare('SELECT id, session_id FROM coord_participants ORDER BY id')
      .all() as Array<{ id: string; session_id: string | null }>;
    assert.deepEqual(
      rows.map((row) => [row.id, row.session_id]),
      [
        ['p_new', 'sess_dup'],
        ['p_old', null],
      ],
    );
    // Re-running migrations is idempotent.
    applyStateSchema(migrated, COORD_SCHEMA_SQL, COORD_SCHEMA_STEPS);
    assert.deepEqual(schemaSnapshot(fresh), schemaSnapshot(migrated));
  } finally {
    fresh.close();
    migrated.close();
  }
});

test('state rows: malformed persisted JSON surfaces typed CoordError instead of crashing raw', () => {
  const db = createDefaultSqlDriver().open(':memory:');
  const store = openCoordStore({ db });
  try {
    store.putStateEntry({
      rootId: 'r1' as ParticipantId,
      key: 'good',
      valueJson: '{"ok":true}',
      value: { ok: true },
      updatedBy: 'agent:r1',
      updatedAt: 1,
    });
    db.prepare('UPDATE coord_state SET value_json = ? WHERE key = ?').run('{bad', 'good');
    assert.throws(
      () => store.getStateEntry('r1' as ParticipantId, 'good'),
      (error: unknown) => error instanceof CoordError && error.code === 'INVALID_STATE',
    );
    assert.throws(
      () => store.listStateEntries('r1' as ParticipantId),
      (error: unknown) => error instanceof CoordError && error.code === 'INVALID_STATE',
    );
    assert.throws(
      () =>
        store.putStateEntry({
          rootId: 'r1' as ParticipantId,
          key: 'good',
          valueJson: '{"ok":false}',
          value: { ok: false },
          expectedVersion: 1,
          updatedBy: 'agent:r1',
          updatedAt: 2,
        }),
      (error: unknown) => error instanceof CoordError && error.code === 'INVALID_STATE',
    );
    assert.throws(
      () =>
        parseStateRow({
          root_id: 'r1',
          key: 'bad',
          value_json: '{bad',
          version: 1,
          updated_by: 'a',
          updated_at: 1,
        }),
      (error: unknown) => error instanceof CoordError && error.code === 'INVALID_STATE',
    );
    const nullRow = parseStateRow({
      root_id: 'r1',
      key: 'null',
      value_json: 'null',
      version: 1,
      updated_by: 'a',
      updated_at: 1,
    });
    assert.equal(nullRow.value, null);
  } finally {
    store.close();
    db.close();
  }
});

test('validation helpers: one slug sanitizer, one cost-tier vocabulary, validated broker params', () => {
  assert.equal(sharedSanitizeSlug, sanitizeSlug);
  assert.equal(sanitizeSlug('  Agent One  '), 'agent-one');
  assert.equal(sanitizeSlug('..hidden'), 'hidden');
  assert.equal(sanitizeSlug('a...b'), 'a.b');
  assert.equal(sanitizeSlug('---'), 'agent');
  assert.equal(sanitizeSlug('---', 'worker'), 'worker');
  assert.equal(sanitizeSlug('Ümaid'), 'maid');

  assert.deepEqual([...COST_TIERS], ['free', 'economy', 'standard', 'frontier']);
  for (const tier of COST_TIERS) {
    assert.equal(isCostTier(tier), true);
    assert.equal(parseCostTier(tier), tier);
    assert.equal(parseCostTierParam({ tier }, 'tier'), tier);
  }
  assert.equal(isCostTier('bogus'), false);
  assert.equal(parseCostTier('Free'), undefined);
  assert.throws(
    () => parseCostTierParam({ tier: 'bogus' }, 'tier'),
    (error: unknown) => error instanceof CoordError && error.code === 'INVALID_STATE',
  );
  assert.throws(
    () => parseCapsParam({ caps: { maxCostTier: 'bogus' } }, 'caps'),
    (error: unknown) => error instanceof CoordError && error.code === 'INVALID_STATE',
  );
  assert.throws(
    () => parseCapsParam({ caps: { maxDepth: 'deep' } }, 'caps'),
    (error: unknown) => error instanceof CoordError && error.code === 'INVALID_STATE',
  );
  assert.throws(
    () => parseScopesParam({ scopes: ['spawn', 'bogus'] }, 'scopes'),
    (error: unknown) => error instanceof CoordError && error.code === 'INVALID_STATE',
  );
  assert.deepEqual(parseScopesParam({ scopes: ['spawn', 'message'] }), ['spawn', 'message']);
  assert.deepEqual(parseCapsParam({ caps: { maxCostTier: 'economy', maxDepth: 2 } }, 'caps'), {
    maxCostTier: 'economy',
    maxDepth: 2,
  });
});
