/**
 * The words-only search index: what it stores, how it upgrades a database from
 * before it, and how recall fills excerpts the store no longer has. Synthetic
 * fixtures only.
 */
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createCtx, openSqlDatabase } from '@dirijen/platform';
import type { Message, Session, StreamItem } from '@dirijen/protocol';
import { createRecallRuntime } from '../src/recall-runtime.ts';
import { createStore, type Store } from '../src/store.ts';

const ctx = createCtx({ quiet: true });

const session = (id: string, overrides: Partial<Session> = {}): Session => ({
  id,
  adapterId: 'adapter-a',
  parentSessionId: null,
  cwd: '/workspace/proj-a',
  title: 'Synthetic session',
  state: 'idle',
  nativeId: `native-${id}`,
  forkFrom: null,
  commands: [],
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
  ...overrides,
});

const prompt = (seq: number, sessionId: string, text: string): StreamItem => ({
  stream: 'runtime',
  seq,
  at: seq,
  sessionId,
  event: { type: 'prompt.submitted', sessionId, turnId: `turn_${seq}`, text },
});

const rows = (dir: string, sql: string): unknown[] => {
  const db = openSqlDatabase(join(dir, 'dirijen.db'), { readonly: true });
  try {
    return db.prepare(sql).all();
  } finally {
    db.close();
  }
};

async function withStore(
  run: (store: Store, dir: string) => Promise<void> | void,
  keepsText: boolean,
): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-index-'));
  const store = createStore(ctx, { dir, keepsText: () => keepsText });
  await store.load();
  try {
    await run(store, dir);
  } finally {
    await store.close();
    await rm(dir, { recursive: true, force: true });
  }
}

test('no message text is stored for a harness that keeps its own history', async () => {
  await withStore((store, dir) => {
    store.putSession(session('s1'));
    store.append(prompt(1, 's1', 'synthetic needle prompt'));
    const hits = store.search({ q: 'needle' });
    assert.deepEqual(
      hits.map((hit) => hit.sessionId),
      ['s1'],
    );
    assert.equal(hits[0]?.snippets[0]?.excerpt, '', 'the store has words, not text');
    assert.deepEqual(rows(dir, 'SELECT content FROM core_kept_messages'), []);
  }, false);
});

test('text is kept when the harness cannot give it back', async () => {
  await withStore((store, dir) => {
    store.putSession(session('s1'));
    store.append(prompt(1, 's1', 'synthetic needle prompt'));
    assert.match(store.search({ q: 'needle' })[0]?.snippets[0]?.excerpt ?? '', /needle prompt/);
    assert.deepEqual(rows(dir, 'SELECT content FROM core_kept_messages'), [
      { content: 'synthetic needle prompt' },
    ]);
  }, true);
});

test('re-indexing a title replaces its entry instead of adding one', async () => {
  await withStore((store, dir) => {
    store.putSession(session('s1', { title: 'first title' }));
    store.putSession(session('s1', { title: 'first title', updatedAt: 2000 }));
    store.putSession(session('s1', { title: 'renamed subject' }));
    assert.equal(rows(dir, 'SELECT id FROM core_search_refs').length, 1);
    assert.deepEqual(store.search({ q: 'first' }), []);
    assert.equal(store.search({ q: 'renamed' }).length, 1);
    assert.equal(store.search({ q: 'renam' }).length, 1, 'partial words match by prefix');
    store.deleteSession('s1');
    assert.deepEqual(rows(dir, 'SELECT id FROM core_search_refs'), []);
    assert.deepEqual(
      rows(dir, "SELECT rowid FROM core_search_words WHERE core_search_words MATCH 'renamed'"),
      [],
    );
  }, false);
});

test('an older database is indexed on open and keeps every old row', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-legacy-index-'));
  const first = createStore(ctx, { dir });
  await first.load();
  first.putSession(session('s1'));
  await first.close();

  const raw = openSqlDatabase(join(dir, 'dirijen.db'));
  raw.exec(`
    DELETE FROM core_meta WHERE key = 'search_words_version';
    CREATE TABLE core_search_chunks (session_id TEXT NOT NULL, seq INTEGER NOT NULL, role TEXT NOT NULL,
      content TEXT NOT NULL, PRIMARY KEY (session_id, seq));
    CREATE VIRTUAL TABLE core_session_search USING fts5(session_id UNINDEXED, seq UNINDEXED, role UNINDEXED,
      title, cwd, body);
    INSERT INTO core_search_chunks VALUES ('s1', 7, 'user', 'legacy needle prompt');
    INSERT INTO core_session_search VALUES ('s1', 7, 'user', '', '', 'legacy needle prompt');
  `);
  raw.close();

  const store = createStore(ctx, { dir, keepsText: () => false });
  await store.load();
  try {
    assert.match(store.search({ q: 'needle' })[0]?.snippets[0]?.excerpt ?? '', /legacy needle prompt/);
    store.rebuildSearchIndex();
    assert.equal(store.search({ q: 'needle' }).length, 1, 'rebuild loses nothing');
    assert.equal(rows(dir, 'SELECT * FROM core_search_chunks').length, 1);
    assert.equal(rows(dir, 'SELECT * FROM core_session_search').length, 1);
    store.deleteSession('s1');
    assert.deepEqual(rows(dir, 'SELECT * FROM core_search_chunks'), []);
    assert.deepEqual(rows(dir, 'SELECT * FROM core_session_search'), []);
  } finally {
    await store.close();
    await rm(dir, { recursive: true, force: true });
  }
});

const nativeMessage = (seq: number, text: string): Message => ({
  id: `msg_${seq}`,
  sessionId: 's1',
  seq,
  at: seq,
  role: 'user',
  blocks: [{ type: 'text', text }],
});

const recallOver = (transcript: Message[] | undefined) =>
  createRecallRuntime({
    listSessions: () => [session('s1')],
    getSession: () => session('s1'),
    searchStore: () => [
      {
        sessionId: 's1',
        adapterId: 'adapter-a',
        title: 'Synthetic session',
        cwd: '/workspace/proj-a',
        updatedAt: 1000,
        nativeId: 'native-s1',
        score: 2,
        snippets: [{ seq: 99, role: 'user', excerpt: '' }],
      },
    ],
    hasIndexedText: () => true,
    projectedMessages: () => [],
    headSeq: () => 1,
    loadNative: async () => transcript,
    now: () => 2000,
  });

test('recall reads the excerpt from the harness transcript', async () => {
  const recall = recallOver([nativeMessage(1, 'unrelated'), nativeMessage(2, 'where the needle is')]);
  const [hit] = await recall.search({ q: 'needle' });
  assert.equal(hit?.snippets[0]?.excerpt, 'where the needle is');
});

test('recall says so when the harness no longer has the transcript', async () => {
  const [hit] = await recallOver(undefined).search({ q: 'needle' });
  assert.equal(hit?.snippets[0]?.excerpt, 'Synthetic session: transcript no longer available');
});

test('re-indexing the event log stores no second copy of its text', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-reindex-'));
  // At open, no adapter has registered yet, so every session looks like one to keep.
  const first = createStore(ctx, { dir, keepsText: () => false });
  await first.load();
  first.putSession(session('s1'));
  first.append(prompt(1, 's1', 'synthetic needle prompt'));
  await first.close();

  const raw = openSqlDatabase(join(dir, 'dirijen.db'));
  raw.exec("DELETE FROM core_meta WHERE key = 'search_words_version'");
  raw.close();

  const again = createStore(ctx, { dir });
  await again.load();
  try {
    assert.equal(again.search({ q: 'needle' }).length, 1);
    assert.deepEqual(rows(dir, 'SELECT content FROM core_kept_messages'), []);
    // New messages are still kept while nothing can give them back.
    again.append(prompt(2, 's1', 'a later prompt'));
    assert.deepEqual(rows(dir, 'SELECT content FROM core_kept_messages'), [{ content: 'a later prompt' }]);
  } finally {
    await again.close();
    await rm(dir, { recursive: true, force: true });
  }
});
