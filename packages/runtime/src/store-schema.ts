/**
 * Core SQLite schema for sessions, attention, events, and recall indexes.
 */
export const CORE_SCHEMA_SQL = `
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;
PRAGMA busy_timeout = 5000;
PRAGMA temp_store = MEMORY;
-- Bounded WAL growth (64MB); cache/mmap already capped at 16MB/64MB.
PRAGMA journal_size_limit = 67108864;
PRAGMA cache_size = -16384;
PRAGMA mmap_size = 67108864;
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
CREATE TABLE IF NOT EXISTS core_search_chunks (
  session_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  role TEXT NOT NULL,
  content TEXT NOT NULL,
  block_type TEXT,
  source TEXT NOT NULL DEFAULT 'dirijen-log',
  PRIMARY KEY (session_id, seq)
);
CREATE VIRTUAL TABLE IF NOT EXISTS core_session_search USING fts5(
  session_id UNINDEXED,
  seq UNINDEXED,
  role UNINDEXED,
  title,
  cwd,
  body,
  tokenize = 'porter unicode61'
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
