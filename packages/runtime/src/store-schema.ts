/**
 * Core SQLite schema for sessions, attention, events, and recall indexes.
 */
export const CORE_SCHEMA_SQL = `
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;
PRAGMA busy_timeout = 5000;
PRAGMA temp_store = FILE;
-- Bounded WAL growth (64MB). A 512KB page cache and no mmap: the database is
-- small, and the OS file cache already serves it.
PRAGMA journal_size_limit = 67108864;
PRAGMA cache_size = -512;
PRAGMA mmap_size = 0;
CREATE TABLE IF NOT EXISTS core_sessions (
  id TEXT PRIMARY KEY,
  data_json TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS core_attention (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  data_json TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_core_attention_session ON core_attention(session_id);
CREATE TABLE IF NOT EXISTS core_events (
  seq INTEGER PRIMARY KEY,
  session_id TEXT,
  stream TEXT NOT NULL,
  event_type TEXT NOT NULL,
  data_json TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_core_events_session ON core_events(session_id, seq);
-- Search indexes words only. core_search_refs maps a (session, seq) to its
-- rowid, so one entry is replaced by key instead of by scanning the index.
CREATE TABLE IF NOT EXISTS core_search_refs (
  id INTEGER PRIMARY KEY,
  session_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  role TEXT NOT NULL,
  UNIQUE (session_id, seq)
);
CREATE VIRTUAL TABLE IF NOT EXISTS core_search_words USING fts5(
  title,
  cwd,
  body,
  content = '',
  contentless_delete = 1,
  tokenize = 'porter unicode61'
);
-- Text Dirijen must keep itself, because the harness cannot give it back.
CREATE TABLE IF NOT EXISTS core_kept_messages (
  id INTEGER PRIMARY KEY,
  session_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  role TEXT NOT NULL,
  block_type TEXT,
  content TEXT NOT NULL,
  UNIQUE (session_id, seq)
);
-- Large lists repeated across sessions and events, zstd-compressed, by hash.
CREATE TABLE IF NOT EXISTS core_shared_values (
  hash TEXT PRIMARY KEY,
  data BLOB NOT NULL
);
CREATE TABLE IF NOT EXISTS core_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS core_queued_prompts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  data_json TEXT NOT NULL
);

`;
