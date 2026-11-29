/**
 * `agy conversations list` -> sessions a client can import, in the directory each
 * one actually ran in.
 *
 * Recorded output, not a live binary: what these cover is the parser and the
 * enrichment. The table shapes are taken from the real command on this machine
 * (366 conversations); the store shapes are taken from agy's own
 * `conversation_summaries.db` and `cache/conversation_metadata.json`.
 *
 * The directory is the point. `agy conversations list` prints no directory column,
 * so without enrichment every entry is imported into whatever folder the dialog was
 * opened from — and a resumed conversation then runs somewhere it never ran.
 */
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { agySpec } from '../src/agy.ts';
import {
  conversationsFromTable,
  firstWorkspace,
  scopeByDirectory,
  workspaceDirs,
  workspacePath,
  workspacesFromMetadata,
} from '../src/agy-sessions.ts';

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

test('the table itself carries no directory', () => {
  // This is the whole reason enrichment exists: if a future build adds the column,
  // this test is where that would surface.
  for (const session of conversationsFromTable(TABLE)) assert.equal(session.cwd, undefined);
});

test('a workspace URI becomes the directory it names', () => {
  assert.equal(workspacePath('file:///home/me/work'), '/home/me/work');
  // Real value from this machine: the path is percent-encoded in the store.
  assert.equal(
    workspacePath('file:///home/me/Documents/bruno/Sample%20API%20Collection'),
    '/home/me/Documents/bruno/Sample API Collection',
  );
  assert.equal(workspacePath('/home/me/plain'), '/home/me/plain');
});

test('a workspace that is not a local directory yields nothing', () => {
  for (const value of [
    '',
    '   ',
    'https://example.com/repo',
    'cloud://proj',
    'relative/path',
    'file://relative',
  ]) {
    assert.equal(workspacePath(value), undefined, `${JSON.stringify(value)} must not become a path`);
  }
  // A stray '%' is not fatal: the raw path beats no path.
  assert.equal(workspacePath('file:///home/me/100%'), '/home/me/100%');
});

test('WorkspaceURIs is read as JSON text or as a real array', () => {
  // The database stores `workspace_uris` as a JSON-encoded string; the JSON cache
  // stores a real array. Both shapes occur, so both are accepted.
  assert.equal(firstWorkspace('["file:///home/me/a"]'), '/home/me/a');
  assert.equal(firstWorkspace(['file:///home/me/a']), '/home/me/a');
  // 5 of 407 conversations name several (`--add-dir`); the FIRST is the directory the
  // conversation was opened in, which is the one it should resume in.
  assert.equal(firstWorkspace('["file:///home/me/a","file:///home/me/b"]'), '/home/me/a');
  assert.equal(firstWorkspace(['', 'file:///home/me/b']), '/home/me/b');
});

test('a WorkspaceURIs value with nothing usable yields nothing', () => {
  for (const value of [undefined, null, '', '   ', '[]', '{}', 'not json', 42, ['https://x'], [null]]) {
    assert.equal(firstWorkspace(value), undefined);
  }
});

test("agy's JSON cache maps each conversation to its directory", () => {
  const cache = {
    conversations: {
      aaa: { summary: { WorkspaceURIs: ['file:///home/me/one'] } },
      bbb: { summary: { WorkspaceURIs: [] } },
      ccc: { summary: {} },
      ddd: {},
    },
  };
  assert.deepEqual([...workspacesFromMetadata(cache)], [['aaa', '/home/me/one']]);
  assert.deepEqual([...workspacesFromMetadata(null)], []);
});

test('a scope keeps what it cannot judge, and drops what it can', () => {
  const sessions = [
    { nativeId: 'in', cwd: '/here' },
    { nativeId: 'out', cwd: '/elsewhere' },
    { nativeId: 'unknown' },
  ];
  // 'unknown' is kept on purpose: filtering it out would make a failed enrichment
  // look exactly like "this harness has no sessions".
  assert.deepEqual(
    scopeByDirectory(sessions, '/here').map((s) => s.nativeId),
    ['in', 'unknown'],
  );
  assert.deepEqual(
    scopeByDirectory(sessions, undefined).map((s) => s.nativeId),
    ['in', 'out', 'unknown'],
  );
});

test('every conversation the CLI lists is matched to its own directory', async () => {
  const home = await mkdtemp(join(tmpdir(), 'agy-home-'));
  try {
    const appDir = join(home, '.gemini', 'antigravity-cli');
    await mkdir(join(appDir, 'cache'), { recursive: true });
    // A cache entry for one id and a database row for another, so the merge itself is
    // covered: the database wins for what it knows, the cache fills the gap.
    await writeFile(
      join(appDir, 'cache', 'conversation_metadata.json'),
      JSON.stringify({
        conversations: { 'from-cache': { summary: { WorkspaceURIs: ['file:///home/me/cache'] } } },
      }),
      'utf8',
    );

    let sqlite: typeof import('node:sqlite') | undefined;
    try {
      sqlite = await import('node:sqlite');
    } catch {
      // node:sqlite is experimental and absent before Node 22.5. The cache-only path
      // is still asserted below, so this test degrades instead of failing.
      sqlite = undefined;
    }

    if (sqlite) {
      const db = new sqlite.DatabaseSync(join(appDir, 'conversation_summaries.db'));
      db.exec('create table conversation_summaries (conversation_id text, workspace_uris text)');
      db.exec(
        'insert into conversation_summaries values ' +
          "('from-db', '[\"file:///home/me/db\"]'), ('from-cache', '[\"file:///home/me/from-db\"]')",
      );
      db.close();
    }

    const dirs = await workspaceDirs(join(home, '.gemini'));
    assert.equal(dirs.get('from-cache'), sqlite ? '/home/me/from-db' : '/home/me/cache');
    if (sqlite) assert.equal(dirs.get('from-db'), '/home/me/db');
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test('a machine with no agy store at all still lists, unenriched', async () => {
  // The enrichment is optional by construction: no store means no directories, not a
  // thrown error that would take the listing down with it.
  assert.deepEqual([...(await workspaceDirs(join(tmpdir(), 'agy-absent-xyz')))], []);
});

test('the agy spec declares nativeSessions, so core can report importable', () => {
  assert.equal(typeof agySpec.nativeSessions, 'function');
});
