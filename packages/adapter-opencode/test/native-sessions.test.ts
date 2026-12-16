/**
 * opencode's stored sessions -> sessions a client can import.
 *
 * Covers the pure mapping of ACP `session/list` entries (`sessionsFromAcpList`)
 * and end-to-end pagination/filtering via a local stub binary.
 */
import assert from 'node:assert/strict';
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { opencodeSpec } from '../src/opencode.ts';
import { opencodeAcpSpec } from '../src/opencode-acp.ts';
import { listOpencodeSessions, sessionsFromAcpList } from '../src/opencode-sessions.ts';

const ENTRIES = [
  {
    sessionId: 'ses_19ca55bedffeS1SuU3ynkmwcds',
    title: 'Survey mobile Flutter source',
    cwd: '/home/user/workspace/api',
    updatedAt: '2026-10-01T12:13:08.877Z',
  },
  {
    sessionId: 'ses_child',
    title: 'Explore helper (@explore subagent)',
    cwd: '/home/user/workspace/api',
    updatedAt: '2026-10-01T12:14:00.000Z',
    _meta: { 'opencode/child-session': { id: 'ses_child', parentID: 'ses_19ca55bedffeS1SuU3ynkmwcds' } },
  },
  { sessionId: 'ses_2', title: '', cwd: null, updatedAt: 1779000000000 },
];

test('ACP session/list entries become sessions; child sessions and blank titles are omitted', () => {
  const sessions = sessionsFromAcpList(ENTRIES);
  assert.equal(sessions.length, 2);
  assert.deepEqual(sessions[0], {
    nativeId: 'ses_19ca55bedffeS1SuU3ynkmwcds',
    title: 'Survey mobile Flutter source',
    cwd: '/home/user/workspace/api',
    updatedAt: Date.parse('2026-10-01T12:13:08.877Z'),
  });
  // A blank title would render as a nameless row, and the client falls back to
  // the id when title is absent — so omit it rather than emitting "".
  assert.deepEqual(sessions[1], { nativeId: 'ses_2', updatedAt: 1779000000000 });
});

test('a directory scope filters on it, and an absent scope keeps everything', () => {
  assert.equal(sessionsFromAcpList(ENTRIES, '/home/user/workspace/api').length, 1);
  assert.equal(sessionsFromAcpList(ENTRIES, '/somewhere/else').length, 0);
  assert.equal(sessionsFromAcpList(ENTRIES).length, 2);
});

test('non-array JSON and junk entries yield nothing', () => {
  assert.deepEqual(sessionsFromAcpList(null), []);
  assert.deepEqual(sessionsFromAcpList({ sessions: ENTRIES }), []);
  assert.deepEqual(sessionsFromAcpList('[]'), []);
  assert.deepEqual(sessionsFromAcpList([{ title: 'no id' }, 'nope', 42]), []);
});

test('listOpencodeSessions paginates over ACP session/list and forwards cwd', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-oc-sessions-'));
  const bin = join(dir, 'opencode');
  const script = `#!/usr/bin/env node
import { createInterface } from 'node:readline';
if (process.argv.slice(2).join(' ') !== 'acp') {
  process.stderr.write('Unexpected args: ' + process.argv.slice(2).join(' ') + '\\n');
  process.exit(1);
}
const send = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
createInterface({ input: process.stdin }).on('line', (line) => {
  if (!line.trim()) return;
  const m = JSON.parse(line);
  if (m.method === 'initialize') {
    return send({ jsonrpc: '2.0', id: m.id, result: { protocolVersion: 1 } });
  }
  if (m.method === 'session/list') {
    if (!m.params.cursor) {
      return send({
        jsonrpc: '2.0',
        id: m.id,
        result: {
          sessions: [
            { sessionId: 'ses_a', cwd: m.params.cwd, title: 'First', updatedAt: '2026-11-30T10:00:00.000Z' },
            { sessionId: 'ses_sub', cwd: m.params.cwd, title: 'Sub', _meta: { 'opencode/child-session': { id: 'ses_sub' } } }
          ],
          nextCursor: 'page2'
        }
      });
    }
    return send({
      jsonrpc: '2.0',
      id: m.id,
      result: {
        sessions: [
          { sessionId: 'ses_a', cwd: m.params.cwd, title: 'Duplicate' },
          { sessionId: 'ses_b', cwd: m.params.cwd, title: 'Second', updatedAt: '2026-11-30T09:00:00.000Z' }
        ]
      }
    });
  }
});
`;
  await writeFile(bin, script);
  await chmod(bin, 0o755);
  try {
    const found = await listOpencodeSessions({
      cwd: '/tmp/proj',
      env: { PATH: `${dir}:${process.env['PATH'] ?? ''}` },
    });
    assert.deepEqual(
      found.map((s) => s.nativeId),
      ['ses_a', 'ses_b'],
    );
    assert.equal(found[0]?.cwd, '/tmp/proj');
    assert.equal(found[0]?.title, 'First');
    assert.equal(found[1]?.title, 'Second');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('both opencode specs declare nativeSessions', () => {
  assert.equal(typeof opencodeSpec.nativeSessions, 'function');
  assert.equal(typeof opencodeAcpSpec.nativeSessions, 'function');
});

test('listOpencodeSessions survives a child that floods stderr (drained, no deadlock)', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-oc-stderr-'));
  const bin = join(dir, 'opencode');
  const script = `#!/usr/bin/env node
import { createInterface } from 'node:readline';
const noise = 'x'.repeat(1024);
for (let i = 0; i < 512; i++) process.stderr.write(noise + '\\n');
const send = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
createInterface({ input: process.stdin }).on('line', (line) => {
  if (!line.trim()) return;
  const m = JSON.parse(line);
  if (m.method === 'initialize') return send({ jsonrpc: '2.0', id: m.id, result: {} });
  if (m.method === 'session/list') {
    return send({ jsonrpc: '2.0', id: m.id, result: { sessions: [{ sessionId: 'ses_x', title: 'T' }] } });
  }
});
`;
  await writeFile(bin, script);
  await chmod(bin, 0o755);
  try {
    const found = await listOpencodeSessions({ env: { PATH: `${dir}:${process.env['PATH'] ?? ''}` } });
    assert.deepEqual(
      found.map((s) => s.nativeId),
      ['ses_x'],
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('listOpencodeSessions returns [] when the child exits immediately', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-oc-dead-'));
  const bin = join(dir, 'opencode');
  await writeFile(bin, '#!/usr/bin/env node\nprocess.exit(1);\n');
  await chmod(bin, 0o755);
  try {
    const found = await listOpencodeSessions({ env: { PATH: `${dir}:${process.env['PATH'] ?? ''}` } });
    assert.deepEqual(found, []);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
