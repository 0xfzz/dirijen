/**
 * Every SQL literal used by the core SQLite store, in one place, so read-only
 * and writable opens cannot drift.
 */
export const STORE_SQL = {
  selectTableNames: "SELECT name FROM sqlite_master WHERE type IN ('table', 'view')",
  selectSessionRows: 'SELECT data_json FROM core_sessions',
  selectAttentionRows: 'SELECT data_json FROM core_attention',
  countSessions: 'SELECT COUNT(*) AS n FROM core_sessions',
  countAttention: 'SELECT COUNT(*) AS n FROM core_attention',
  countEvents: 'SELECT COUNT(*) AS n FROM core_events',
  selectEventDataRows: 'SELECT data_json FROM core_events ORDER BY seq ASC',
  countSearchChunks: 'SELECT COUNT(*) AS n FROM core_search_chunks',
  sourceCounts: 'SELECT source, COUNT(*) AS n FROM core_search_chunks GROUP BY source',
  searchIndexVersion: "SELECT value FROM core_meta WHERE key = 'search_index_version'",
  dropLegacyHandoff: 'DROP INDEX IF EXISTS idx_core_handoffs_source; DROP TABLE IF EXISTS core_handoffs;',
  upsertSession: 'INSERT OR REPLACE INTO core_sessions (id, data_json, updated_at) VALUES (?, ?, ?)',
  deleteSession: 'DELETE FROM core_sessions WHERE id = ?',
  upsertAttention: 'INSERT OR REPLACE INTO core_attention (id, session_id, data_json) VALUES (?, ?, ?)',
  deleteAttentionForSession: 'DELETE FROM core_attention WHERE session_id = ?',
  insertEvent:
    'INSERT OR REPLACE INTO core_events (seq, session_id, stream, event_type, data_json) VALUES (?, ?, ?, ?, ?)',
  readLog:
    'SELECT data_json FROM (SELECT seq, data_json, ROW_NUMBER() OVER (PARTITION BY session_id ORDER BY seq DESC) AS newest FROM core_events) WHERE newest <= ? ORDER BY seq ASC',
  eventSessionIds: 'SELECT DISTINCT session_id FROM core_events',
  sessionEventsAfter: 'SELECT data_json FROM core_events WHERE session_id IS ? AND seq > ? ORDER BY seq ASC',
  updateEvent: 'UPDATE core_events SET data_json = ? WHERE seq = ?',
  deleteEvent: 'DELETE FROM core_events WHERE seq = ?',
  trimSessionEvents:
    'DELETE FROM core_events WHERE session_id IS ? AND seq <= (SELECT seq FROM core_events WHERE session_id IS ? ORDER BY seq DESC LIMIT 1 OFFSET ?)',
  trimDeletedSessionEvents:
    "DELETE FROM core_events WHERE seq IN (SELECT seq FROM core_events WHERE session_id IN (SELECT session_id FROM core_events WHERE event_type = 'session.deleted') ORDER BY seq DESC LIMIT -1 OFFSET ?)",
  searchInsert:
    'INSERT INTO core_session_search (session_id, seq, role, title, cwd, body) VALUES (?, ?, ?, ?, ?, ?)',
  searchDeleteChunk: 'DELETE FROM core_session_search WHERE session_id = ? AND seq = ?',
  searchDeleteSession: 'DELETE FROM core_session_search WHERE session_id = ?',
  chunkUpsert:
    'INSERT OR REPLACE INTO core_search_chunks (session_id, seq, role, content, block_type, source) VALUES (?, ?, ?, ?, ?, ?)',
  chunkDeleteSession: 'DELETE FROM core_search_chunks WHERE session_id = ?',
  chunkList: 'SELECT session_id, seq, role, content FROM core_search_chunks ORDER BY session_id, seq',
  search:
    'SELECT session_id, seq, role, body, bm25(core_session_search) AS rank FROM core_session_search WHERE core_session_search MATCH ? ORDER BY rank ASC LIMIT ?',
  metaGet: 'SELECT value FROM core_meta WHERE key = ?',
  metaSet: 'INSERT OR REPLACE INTO core_meta (key, value) VALUES (?, ?)',
  clearSearch: 'DELETE FROM core_session_search',
  clearChunks: 'DELETE FROM core_search_chunks',
} as const;
