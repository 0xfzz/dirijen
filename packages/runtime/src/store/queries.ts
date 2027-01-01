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
  countSearchChunks: 'SELECT COUNT(*) AS n FROM core_search_refs',
  searchIndexVersion: "SELECT value FROM core_meta WHERE key = 'search_words_version'",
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
  sharedPut: 'INSERT OR IGNORE INTO core_shared_values (hash, data) VALUES (?, ?)',
  sharedGet: 'SELECT data FROM core_shared_values WHERE hash = ?',
  sharedHashes: 'SELECT hash FROM core_shared_values',
  sharedDelete: 'DELETE FROM core_shared_values WHERE hash = ?',
  sharedReferrers:
    'SELECT data_json FROM core_sessions WHERE instr(data_json, \'"$shared"\') > 0 UNION ALL SELECT data_json FROM core_events WHERE instr(data_json, \'"$shared"\') > 0',
  refId: 'SELECT id FROM core_search_refs WHERE session_id = ? AND seq = ?',
  refInsert: 'INSERT INTO core_search_refs (session_id, seq, role) VALUES (?, ?, ?)',
  refUpdate: 'UPDATE core_search_refs SET role = ? WHERE id = ?',
  refHasMessages: 'SELECT 1 FROM core_search_refs WHERE session_id = ? AND seq > 0 LIMIT 1',
  refSessionIds: 'SELECT DISTINCT session_id FROM core_search_refs',
  refDeleteSession: 'DELETE FROM core_search_refs WHERE session_id = ?',
  wordsInsert: 'INSERT INTO core_search_words (rowid, title, cwd, body) VALUES (?, ?, ?, ?)',
  wordsDelete: 'DELETE FROM core_search_words WHERE rowid = ?',
  wordsDeleteSession:
    'DELETE FROM core_search_words WHERE rowid IN (SELECT id FROM core_search_refs WHERE session_id = ?)',
  keptUpsert:
    'INSERT OR REPLACE INTO core_kept_messages (session_id, seq, role, block_type, content) VALUES (?, ?, ?, ?, ?)',
  keptText: 'SELECT content FROM core_kept_messages WHERE session_id = ? AND seq = ?',
  keptSession:
    'SELECT session_id, seq, role, block_type, content FROM core_kept_messages WHERE session_id = ? ORDER BY seq',
  keptSessionIds: 'SELECT DISTINCT session_id FROM core_kept_messages',
  keptDeleteSession: 'DELETE FROM core_kept_messages WHERE session_id = ?',
  search:
    'SELECT r.session_id AS session_id, r.seq AS seq, r.role AS role, bm25(core_search_words) AS rank FROM core_search_words JOIN core_search_refs r ON r.id = core_search_words.rowid WHERE core_search_words MATCH ? ORDER BY rank ASC LIMIT ?',
  // Tables of databases written before the words-only index. Nothing writes to
  // them; transcript cleanup empties and drops them.
  legacyText: 'SELECT content FROM core_search_chunks WHERE session_id = ? AND seq = ?',
  legacySession:
    'SELECT session_id, seq, role, block_type, content FROM core_search_chunks WHERE session_id = ? ORDER BY seq',
  legacySessionIds: 'SELECT DISTINCT session_id FROM core_search_chunks',
  legacyDeleteSession: 'DELETE FROM core_search_chunks WHERE session_id = ?',
  legacyWordsDeleteSession: 'DELETE FROM core_session_search WHERE session_id = ?',
  metaGet: 'SELECT value FROM core_meta WHERE key = ?',
  metaSet: 'INSERT OR REPLACE INTO core_meta (key, value) VALUES (?, ?)',
} as const;
