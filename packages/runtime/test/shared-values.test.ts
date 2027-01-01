/** Lists stored once by hash, and compressed kept text. Synthetic fixtures only. */
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createCtx, openSqlDatabase } from '@dirijen/platform';
import type { Session, StreamItem } from '@dirijen/protocol';
import { createStore } from '../src/store.ts';

const ctx = createCtx({ quiet: true });

const commands = Array.from({ length: 30 }, (_, i) => ({
  name: `command-${i}`,
  description: 'synthetic command',
}));

const session = (id: string): Session => ({
  id,
  adapterId: 'adapter-a',
  parentSessionId: null,
  cwd: '/workspace/proj-a',
  title: 'Synthetic session',
  state: 'idle',
  nativeId: null,
  forkFrom: null,
  commands,
  availableModes: [],
  availableEfforts: [],
  createdAt: 1000,
  updatedAt: 1000,
  lastSeq: 0,
  pendingAttention: [],
  generation: 0,
  preAuthorized: false,
  onNoAnswer: 'deny',
  preAuthorize: null,
});

const commandsEvent = (seq: number, sessionId: string): StreamItem => ({
  stream: 'runtime',
  seq,
  at: seq,
  sessionId,
  event: { type: 'session.commands', sessionId, commands },
});

const query = <T>(dir: string, sql: string): T[] => {
  const db = openSqlDatabase(join(dir, 'dirijen.db'), { readonly: true });
  try {
    return db.prepare(sql).all() as T[];
  } finally {
    db.close();
  }
};

test('a repeated list is stored once, restored on read, and dropped when unused', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-shared-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const first = createStore(ctx, { dir });
  await first.load();
  first.putSession(session('s1'));
  first.putSession(session('s2'));
  first.append(commandsEvent(1, 's1'));
  first.append(commandsEvent(2, 's2'));
  await first.close();

  assert.equal(query(dir, 'SELECT hash FROM core_shared_values').length, 1);
  const [row] = query<{ data_json: string }>(dir, "SELECT data_json FROM core_sessions WHERE id = 's1'");
  const raw = JSON.parse(row?.data_json ?? '{}') as { commands: unknown[] };
  // An older Dirijen reads this as a session whose commands are not known yet.
  assert.deepEqual(raw.commands, []);

  const again = createStore(ctx, { dir });
  await again.load();
  assert.deepEqual(again.getSession('s1')?.commands, commands);
  const log = await again.readLog();
  assert.deepEqual(
    log.map((item) => item.event),
    [commandsEvent(1, 's1').event, commandsEvent(2, 's2').event],
  );
  again.deleteSession('s1');
  again.deleteSession('s2');
  await again.close();

  const db = openSqlDatabase(join(dir, 'dirijen.db'));
  db.exec('DELETE FROM core_events');
  db.close();
  const last = createStore(ctx, { dir });
  await last.load();
  await last.close();
  assert.deepEqual(query(dir, 'SELECT hash FROM core_shared_values'), []);
});

test('long kept text is stored compressed and still searchable', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-packed-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const text = `needle ${'synthetic filler line\n'.repeat(200)}`;
  const store = createStore(ctx, { dir });
  await store.load();
  try {
    store.putSession(session('s1'));
    store.append({
      stream: 'runtime',
      seq: 1,
      at: 1,
      sessionId: 's1',
      event: { type: 'prompt.submitted', sessionId: 's1', turnId: 'turn_1', text },
    });
    const [kept] = query<{ kind: string; size: number }>(
      dir,
      'SELECT typeof(content) AS kind, length(content) AS size FROM core_kept_messages',
    );
    assert.equal(kept?.kind, 'blob');
    assert.ok((kept?.size ?? Number.POSITIVE_INFINITY) < text.length / 4);
    assert.match(store.search({ q: 'needle' })[0]?.snippets[0]?.excerpt ?? '', /needle synthetic/);
    const regex = store.search({ q: '', mode: 'regex', pattern: 'filler line' });
    assert.equal(regex.length, 1);
  } finally {
    await store.close();
  }
});
