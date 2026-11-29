/**
 * opencode's stored sessions -> sessions a client can import.
 *
 * Recorded rows, not a live database: these cover the mapping and the scope rules.
 * The rows are shaped exactly like `opencode db "<sql>" --format json` output on
 * this machine, including the subagent session that real data contains.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { opencodeSpec } from '../src/opencode.ts';
import { opencodeAcpSpec } from '../src/opencode-acp.ts';
import { SESSIONS_QUERY, sessionsFromRows } from '../src/opencode-sessions.ts';

const ROWS = [
  {
    id: 'ses_19ca55bedffeS1SuU3ynkmwcds',
    title: 'Survey mobile Flutter source',
    directory: '/home/user/workspace/api',
    time_updated: 1779886648142,
  },
  { id: 'ses_2', title: '', directory: null, time_updated: 1779000000000 },
];

test('rows become sessions, with absent values omitted rather than emptied', () => {
  const sessions = sessionsFromRows(ROWS);
  assert.equal(sessions.length, 2);
  assert.deepEqual(sessions[0], {
    nativeId: 'ses_19ca55bedffeS1SuU3ynkmwcds',
    title: 'Survey mobile Flutter source',
    cwd: '/home/user/workspace/api',
    updatedAt: 1779886648142,
  });
  // A blank title would render as a nameless row, and the client already falls back
  // to the id when the title is absent — so it must be absent, not "".
  assert.deepEqual(sessions[1], { nativeId: 'ses_2', updatedAt: 1779000000000 });
});

test('time_updated passes through as epoch milliseconds, unconverted', () => {
  const [session] = sessionsFromRows([ROWS[0]]);
  assert.equal(session?.updatedAt, 1779886648142);
  assert.equal(new Date(session?.updatedAt as number).getUTCFullYear(), 2026);
});

test('a directory scope filters on it, and an absent scope keeps everything', () => {
  assert.equal(sessionsFromRows(ROWS, '/home/user/workspace/api').length, 1);
  assert.equal(sessionsFromRows(ROWS, '/somewhere/else').length, 0);
  assert.equal(sessionsFromRows(ROWS).length, 2);
});

test('the query excludes subagent and archived sessions', () => {
  // Every row with a parent is a subagent run ("... (@explore subagent)"), and
  // archived sessions are ones the user put away — neither belongs in an import list.
  assert.match(SESSIONS_QUERY, /parent_id is null/);
  assert.match(SESSIONS_QUERY, /time_archived is null/);
  assert.match(SESSIONS_QUERY, /order by time_updated desc/);
});

test('non-array JSON and junk rows yield nothing', () => {
  assert.deepEqual(sessionsFromRows(null), []);
  assert.deepEqual(sessionsFromRows({ data: ROWS }), []);
  assert.deepEqual(sessionsFromRows('[]'), []);
  assert.deepEqual(sessionsFromRows([{ title: 'no id' }, 'nope', 42]), []);
});

test('both opencode specs declare nativeSessions', () => {
  // The exec spec and the ACP spec are separate adapters; a user gets whichever one
  // they load, and import has to work in both.
  assert.equal(typeof opencodeSpec.nativeSessions, 'function');
  assert.equal(typeof opencodeAcpSpec.nativeSessions, 'function');
});
