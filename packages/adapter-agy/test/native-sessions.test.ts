/**
 * `agy conversations list` -> sessions a client can import.
 *
 * Recorded output, not a live binary: what these tests cover is the parser, and a
 * suite that needed `agy` installed could not run on CI or on a machine without it.
 * The shapes are taken from the real command on this machine (366 conversations).
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { agySpec } from '../src/agy.ts';
import { conversationsFromTable } from '../src/agy-sessions.ts';

const TABLE = [
  'Saved conversations: 3 (total 94.3 MB)',
  '',
  'ID                                    SIZE     MODIFIED          STATUS  TITLE',
  '53aec552-8ed0-49ef-a390-8e7fc933e8aa  42.3 MB  2026-11-28 00:23  idle    Web Design System Coverage Plan',
  'f3ec594c-2c96-4113-bd2e-0d2e65c0dc4a  34.2 MB  2026-11-28 14:54  idle    Git Branch Merge To Main',
  'd384f4f2-85ee-4ebf-b5e7-72416061536b  17.8 MB  2026-09-28 22:39  idle    PIN Auth Security Documentation',
].join('\n');

test('the table becomes sessions, newest first', () => {
  const sessions = conversationsFromTable(TABLE);
  assert.equal(sessions.length, 3);
  assert.deepEqual(
    sessions.map((session) => session.title),
    ['Git Branch Merge To Main', 'Web Design System Coverage Plan', 'PIN Auth Security Documentation'],
  );
  assert.equal(sessions[1]?.nativeId, '53aec552-8ed0-49ef-a390-8e7fc933e8aa');
});

test('the summary line and the header row are not sessions', () => {
  for (const session of conversationsFromTable(TABLE)) {
    assert.match(session.nativeId, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
  }
});

test('a title containing a wide gap keeps all of its words', () => {
  const row = '7c9e6679-7425-40de-944b-e07fc1f90ae7  1.2 MB  2026-11-01 09:05  idle    fix  the   build';
  const [session] = conversationsFromTable(row);
  // Columns are split on 2+ spaces, so a title that contains one must be rejoined
  // rather than silently truncated to "fix".
  assert.equal(session?.title?.replace(/\s+/g, ' '), 'fix the build');
});

test('MODIFIED is read as local wall-clock time', () => {
  const [session] = conversationsFromTable(TABLE);
  assert.equal(typeof session?.updatedAt, 'number');
  const local = new Date(session?.updatedAt as number);
  // No timezone is printed, so the value is local time — the same clock the CLI used.
  assert.equal(local.getFullYear(), 2026);
  assert.equal(local.getMonth(), 10); // November
  assert.equal(local.getHours(), 14);
  assert.equal(local.getMinutes(), 54);
});

test('empty or unrecognizable output yields nothing, without throwing', () => {
  assert.deepEqual(conversationsFromTable(''), []);
  assert.deepEqual(conversationsFromTable('Saved conversations: 0 (total 0 B)'), []);
  assert.deepEqual(conversationsFromTable('not a row at all'), []);
  // A row cut off mid-line by the CLI must be skipped, not crash the listing.
  assert.deepEqual(conversationsFromTable('53aec552-8ed0-49ef-a390'), []);
});

test('the agy spec declares nativeSessions, so core can report importable', () => {
  assert.equal(typeof agySpec.nativeSessions, 'function');
});
