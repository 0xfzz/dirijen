/**
 * Shared SQLite connection & schema bootstrap for `@dirijen/web`.
 *
 * Uses `@dirijen/platform`'s portable `SqlDriver` (`bun:sqlite`) and shared
 * `openStateDatabase` bootstrap (WAL mode, `foreign_keys = ON`, additive
 * migrations, and `0o600` owner-only permissions) so web state stays fast,
 * atomic, and relational inside `<stateDir>/dirijen.db`.
 *
 * Core opens that same file for the `core_*` tables; this schema owns the web
 * tables below. The filename is shared by convention, not a cross-package API.
 */

import { join } from 'node:path';
import {
  createDefaultSqlDriver,
  DEFAULT_STATE_DATABASE_PRAGMAS,
  openStateDatabase,
  type SqlDatabase,
  type SqlDriver,
  type SqlStatement,
  secureStateDatabasePermissions,
} from '@dirijen/platform';

export interface WebDatabase {
  readonly db: SqlDatabase;
  readonly dbPath: string | null;
  readonly owned: boolean;
  close(): Promise<void>;
}

/** Tighten db/`-wal`/`-shm` permissions via the shared platform helper. */
export async function secureSqlitePermissions(dbPath: string | null): Promise<void> {
  await secureStateDatabasePermissions(dbPath);
}

const WEB_SCHEMA = `
  CREATE TABLE IF NOT EXISTS workspaces (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    panes_json TEXT
  );

  CREATE TABLE IF NOT EXISTS panes (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    session_ids_json TEXT NOT NULL DEFAULT '[]',
    settings_json TEXT,
    created_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS session_meta (
    session_id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    seen INTEGER NOT NULL DEFAULT 0,
    unread_turn INTEGER NOT NULL DEFAULT 0,
    archived INTEGER NOT NULL DEFAULT 0,
    custom_title TEXT,
    title_source TEXT,
    auth_snapshot_json TEXT,
    prompt_attachments_json TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_session_meta_workspace ON session_meta(workspace_id);

  CREATE TABLE IF NOT EXISTS web_settings (
    key TEXT PRIMARY KEY,
    value_json TEXT NOT NULL,
    updated_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS prompt_drafts (
    session_id TEXT PRIMARY KEY REFERENCES session_meta(session_id) ON DELETE CASCADE,
    text TEXT NOT NULL DEFAULT '',
    references_json TEXT NOT NULL DEFAULT '[]',
    updated_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS prompt_history (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id TEXT REFERENCES session_meta(session_id) ON DELETE SET NULL,
    workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    text TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_prompt_history_workspace_created
    ON prompt_history(workspace_id, created_at DESC, id DESC);
  CREATE INDEX IF NOT EXISTS idx_prompt_history_session_created
    ON prompt_history(session_id, created_at DESC, id DESC);

  -- Durable prompt intent and accepted response. Only hashes and stable output
  -- identifiers are stored; request bodies, transformed text, and auth never
  -- enter this table. Prepared/in-flight rows are never pruned automatically.
  CREATE TABLE IF NOT EXISTS prompt_requests (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id TEXT NOT NULL,
    client_request_id TEXT NOT NULL,
    fingerprint TEXT NOT NULL,
    owner_token TEXT NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('prepared', 'in-flight', 'accepted')),
    created_at INTEGER NOT NULL,
    in_flight_at INTEGER,
    accepted_at INTEGER,
    queued INTEGER,
    turn_id TEXT,
    response_state TEXT,
    UNIQUE(session_id, client_request_id)
  );
  CREATE INDEX IF NOT EXISTS idx_prompt_requests_accepted
    ON prompt_requests(state, accepted_at DESC, id DESC);

  CREATE TABLE IF NOT EXISTS auth_config (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    jwt_secret TEXT NOT NULL,
    updated_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS auth_families (
    id TEXT PRIMARY KEY,
    transport TEXT NOT NULL,
    current_token_hash TEXT NOT NULL,
    previous_token_hashes_json TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    absolute_expires_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    last_used_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS attachments (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    media_type TEXT NOT NULL,
    size INTEGER NOT NULL,
    file_path TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    workspace_root TEXT
  );

  -- Plugin management (PRD section 8.1). Discovery/resolution/lifecycle write
  -- these; foreign_keys=ON means plugin_settings/plugin_migrations/plugin_kv
  -- rows are removed with their owning plugin, and a plugin row must exist first.
  CREATE TABLE IF NOT EXISTS plugins (
    id TEXT PRIMARY KEY,
    source_type TEXT NOT NULL DEFAULT 'builtin',
    source_path TEXT NOT NULL DEFAULT '',
    version TEXT NOT NULL DEFAULT '0.0.0',
    enabled INTEGER NOT NULL DEFAULT 1,
    load_order INTEGER NOT NULL DEFAULT 0,
    priority_override INTEGER,
    granted_caps_json TEXT NOT NULL DEFAULT '[]',
    status TEXT NOT NULL DEFAULT 'discovered',
    last_error TEXT,
    updated_at INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX IF NOT EXISTS idx_plugins_load_order ON plugins(load_order, id);

  CREATE TABLE IF NOT EXISTS plugin_settings (
    plugin_id TEXT PRIMARY KEY REFERENCES plugins(id) ON DELETE CASCADE,
    settings_json TEXT NOT NULL DEFAULT '{}',
    updated_at INTEGER NOT NULL DEFAULT 0
  );

  CREATE TABLE IF NOT EXISTS plugin_migrations (
    plugin_id TEXT NOT NULL REFERENCES plugins(id) ON DELETE CASCADE,
    version INTEGER NOT NULL,
    applied_at INTEGER NOT NULL,
    PRIMARY KEY (plugin_id, version)
  );

  CREATE TABLE IF NOT EXISTS plugin_kv (
    plugin_id TEXT NOT NULL REFERENCES plugins(id) ON DELETE CASCADE,
    scope_key TEXT NOT NULL DEFAULT 'global',
    key TEXT NOT NULL,
    value_json TEXT NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (plugin_id, scope_key, key)
  );
  -- No separate (plugin_id, scope_key) index: the primary key above already
  -- covers it as a prefix, so a second index only taxed every KV write.

  -- Harness (adapter) management. A BYO harness is discovered from disk and
  -- configured by the host; this table is the host's own decision record, so the
  -- adapter package never needs database access.
  CREATE TABLE IF NOT EXISTS adapter_harnesses (
    id TEXT PRIMARY KEY,
    enabled INTEGER NOT NULL DEFAULT 1,
    priority INTEGER NOT NULL DEFAULT 0,
    settings_json TEXT NOT NULL DEFAULT '{}',
    package_spec TEXT,
    last_error TEXT,
    updated_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_adapter_harnesses_priority ON adapter_harnesses(priority DESC, id);
`;

/**
 * Cache prepared statements by SQL text. Callers throughout the web layer
 * prepare per call (drafts, prompt history, snapshots); re-preparing the same
 * SQL on every call dominated short reads/writes. Statements expose only
 * synchronous `get`/`all`/`run`, so sharing one prepared statement across
 * sequential calls is safe (each call binds and steps to completion).
 * Bounded: the cache is simply cleared when it grows past the cap.
 */
function withStatementCache(
  db: SqlDatabase,
  maxCachedStatements = 256,
): {
  readonly db: SqlDatabase;
  clear(): void;
} {
  const cache = new Map<string, SqlStatement>();
  return {
    db: {
      prepare(sql: string): SqlStatement {
        const hit = cache.get(sql);
        if (hit !== undefined) return hit;
        const stmt = db.prepare(sql);
        if (cache.size >= maxCachedStatements) cache.clear();
        cache.set(sql, stmt);
        return stmt;
      },
      exec(sql: string): void {
        db.exec(sql);
      },
      close(): void {
        cache.clear();
        db.close();
      },
    },
    clear(): void {
      cache.clear();
    },
  };
}

export async function openWebDatabase(
  stateDir?: string,
  owned = true,
  sqlDriver: SqlDriver = createDefaultSqlDriver(),
): Promise<WebDatabase> {
  const dbPath = stateDir ? join(stateDir, 'dirijen.db') : undefined;
  const handle = openStateDatabase({
    ...(dbPath !== undefined ? { path: dbPath } : {}),
    driver: sqlDriver,
    pragmas: {
      ...DEFAULT_STATE_DATABASE_PRAGMAS,
      pageSize: 8192,
      cacheSize: -8192,
    },
    schemaSql: `${WEB_SCHEMA}
DROP INDEX IF EXISTS idx_plugin_kv_scope;`,
    steps: [
      { kind: 'column', table: 'workspaces', column: 'panes_json', definition: 'TEXT' },
      { kind: 'column', table: 'session_meta', column: 'auth_snapshot_json', definition: 'TEXT' },
      { kind: 'column', table: 'attachments', column: 'workspace_root', definition: 'TEXT' },
    ],
    optimize: true,
  });
  const cached = withStatementCache(handle.db);

  return {
    db: cached.db,
    dbPath: handle.path,
    owned,
    async close() {
      if (handle.closed) return;
      cached.clear();
      await handle.closeAsync();
    },
  };
}
