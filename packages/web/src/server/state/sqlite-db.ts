/**
 * Shared SQLite connection & schema bootstrap for `@dirijen/web`.
 *
 * Uses `@dirijen/core`'s portable `SqlDriver` (`bun:sqlite` on Bun, `node:sqlite`
 * on Node) with WAL mode, `foreign_keys = ON`, and `0o600` permissions so
 * workspace, session-ownership, draft, history, attachment, and auth state
 * stay fast, atomic, and relational inside `<stateDir>/dirijen.db`.
 *
 * Core opens that same file for the `core_*` tables; this schema owns the web
 * tables below. The filename is shared by convention, not a cross-package API.
 */

import { chmod, mkdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { createDefaultSqlDriver, type SqlDatabase, type SqlDriver } from '@dirijen/core';

export interface WebDatabase {
  readonly db: SqlDatabase;
  readonly dbPath: string | null;
  readonly owned: boolean;
  close(): Promise<void>;
}

async function chmodIfExists(path: string, mode: number): Promise<void> {
  try {
    await stat(path);
    await chmod(path, mode);
  } catch {
    /* file absent */
  }
}

export async function secureSqlitePermissions(dbPath: string | null): Promise<void> {
  if (!dbPath || process.platform === 'win32') return;
  await chmodIfExists(dbPath, 0o600);
  await chmodIfExists(`${dbPath}-wal`, 0o600);
  await chmodIfExists(`${dbPath}-shm`, 0o600);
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
    prompt_attachments_json TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_session_meta_workspace ON session_meta(workspace_id);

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
    created_at INTEGER NOT NULL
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
  CREATE INDEX IF NOT EXISTS idx_plugin_kv_scope ON plugin_kv(plugin_id, scope_key);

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

export async function openWebDatabase(
  stateDir?: string,
  owned = true,
  sqlDriver: SqlDriver = createDefaultSqlDriver(),
): Promise<WebDatabase> {
  const dbPath = stateDir ? join(stateDir, 'dirijen.db') : null;
  if (stateDir) {
    await mkdir(stateDir, { recursive: true, mode: 0o700 });
  }
  const db = sqlDriver.open(dbPath ?? ':memory:');
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 5000;
    PRAGMA temp_store = MEMORY;
    ${WEB_SCHEMA}
  `);
  const wsCols = db.prepare('PRAGMA table_info(workspaces)').all() as Array<{ name: string }>;
  if (!wsCols.some((col) => col.name === 'panes_json')) {
    db.exec('ALTER TABLE workspaces ADD COLUMN panes_json TEXT;');
  }
  await secureSqlitePermissions(dbPath);

  let closed = false;
  return {
    db,
    dbPath,
    owned,
    async close() {
      if (closed) return;
      closed = true;
      if (dbPath) {
        try {
          db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
        } catch {
          /* another connection may still be closing */
        }
      }
      db.close();
      await secureSqlitePermissions(dbPath);
    },
  };
}
