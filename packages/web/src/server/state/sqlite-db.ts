/**
 * Shared SQLite connection & schema bootstrap for `@dirijen/web`.
 *
 * Uses Node's built-in synchronous C++ SQLite binding (`node:sqlite`
 * `DatabaseSync`) with WAL mode, `foreign_keys = ON`, and `0o600` permissions so
 * workspace, session-ownership, draft, history, attachment, and auth state
 * stay fast, atomic, and relational inside `<stateDir>/dirijen.db`.
 */

import { chmod, mkdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export interface WebDatabase {
  readonly db: DatabaseSync;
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
`;

export async function openWebDatabase(stateDir?: string, owned = true): Promise<WebDatabase> {
  const dbPath = stateDir ? join(stateDir, 'dirijen.db') : null;
  if (stateDir) {
    await mkdir(stateDir, { recursive: true, mode: 0o700 });
  }
  const db = new DatabaseSync(dbPath ?? ':memory:');
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 5000;
    PRAGMA temp_store = MEMORY;
    ${WEB_SCHEMA}
  `);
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
