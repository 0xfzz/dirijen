/**
 * Cross-session search and recall digests: the FTS-backed store index, its
 * read-only observer mode, and the pure digest builder. Synthetic fixtures
 * only.
 */

import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createCtx, openSqlDatabase } from '@dirijen/platform';
import type { Message, Session, StreamItem } from '@dirijen/protocol';
import { awaitWithSignal } from '../src/recall/abort.ts';
import { createRecallSearch } from '../src/recall/rank.ts';
import { buildDigest } from '../src/recall.ts';
import { createStore } from '../src/store.ts';

const tmp = () => mkdtemp(join(tmpdir(), 'dirijen-search-'));

function makeSession(overrides: Partial<Session> & { id: string }): Session {
  return {
    adapterId: 'adapter-a',
    parentSessionId: null,
    cwd: '/workspace/proj-a',
    title: 'Synthetic session',
    state: 'idle',
    nativeId: `native-${overrides.id}`,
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
  };
}

const promptItem = (seq: number, sessionId: string, text: string): StreamItem => ({
  stream: 'runtime',
  seq,
  at: seq,
  sessionId,
  event: { type: 'prompt.submitted', sessionId, turnId: `turn_${seq}`, text },
});

const completedItem = (seq: number, sessionId: string, adapterId: string, text: string): StreamItem =>
  ({
    stream: 'agent',
    seq,
    at: seq,
    sessionId,
    adapterId,
    parentSessionId: null,
    event: { type: 'turn.completed', stopReason: 'end_turn', text },
  }) as unknown as StreamItem;

const message = (seq: number, role: Message['role'], text: string, blocks?: Message['blocks']): Message => ({
  id: `msg_${seq}`,
  sessionId: 'ses_synthetic1',
  seq,
  at: seq,
  role,
  blocks: blocks ?? [{ type: 'text', text }],
});

test('recall search — minScore filters keyword tail and native-only hits', async () => {
  const makeHit = (id: string, score: number) => ({
    sessionId: id,
    adapterId: 'a1',
    title: id,
    cwd: '/work',
    updatedAt: 0,
    nativeId: null,
    score,
    snippets: [{ seq: 1, role: 'assistant', excerpt: 'needle' }],
  });
  const session = makeSession({ id: 'native_1' });
  let keywordHits = [
    ...Array.from({ length: 20 }, (_, index) => makeHit(`s${index + 1}`, 5)),
    makeHit('s21', 0.1),
  ];
  const search = createRecallSearch({
    deps: {
      listSessions: () => [session],
      getSession: () => session,
      searchStore: () => keywordHits,
      projectedMessages: () => [],
      headSeq: () => 1,
      loadNative: async () => undefined,
      now: () => 0,
      providers: [],
      rankers: [],
    } as never,
    compileFor: async (target) =>
      ({
        sessionId: target.id,
        projectionHeadSeq: 1,
        source: 'native:a1',
        nodes: [
          {
            type: 'text',
            content: ['needle line'],
            searchable: true,
            startLine: 0,
            endLine: 0,
            seq: 1,
            role: 'assistant',
          },
        ],
        lines: ['needle line'],
        irLineCount: 1,
        compactSummary: false,
        redactionCount: 0,
      }) as never,
  });

  const keyword = await search({ q: 'needle', minScore: 1 });
  assert.equal(keyword.length, 20);
  assert.ok(keyword.every((hit) => hit.sessionId !== 's21'));

  keywordHits = [];
  const nativeOnly = await search({ q: 'needle', minScore: 2 });
  assert.equal(nativeOnly.length, 0);
});

test('search — ranked hits, snippets, filters, deletion, reopen with backfill', async () => {
  const dir = await tmp();
  const ctx = createCtx({ quiet: true });
  const store = createStore(ctx, { dir });
  await store.load();
  try {
    store.putSession(
      makeSession({
        id: 'ses_synthetic1',
        adapterId: 'adapter-a',
        cwd: '/workspace/proj-a',
        updatedAt: 1000,
      }),
    );
    store.putSession(
      makeSession({
        id: 'ses_synthetic2',
        adapterId: 'adapter-b',
        cwd: '/workspace/proj-b',
        title: 'Other work',
        updatedAt: 2000,
      }),
    );
    store.append(promptItem(1, 'ses_synthetic1', 'please fix the needleToken cache'));
    store.append(
      completedItem(
        2,
        'ses_synthetic1',
        'adapter-a',
        'needleToken needleToken needleToken needleToken handled',
      ),
    );
    store.append(promptItem(3, 'ses_synthetic2', 'a single needleToken mention'));

    const hits = store.search({ q: 'needleToken' });
    assert.equal(hits.length, 2, 'both sessions found');
    assert.equal(hits[0]!.sessionId, 'ses_synthetic1', 'the denser match ranks first');
    assert.equal(hits[0]!.adapterId, 'adapter-a');
    assert.equal(hits[0]!.cwd, '/workspace/proj-a');
    assert.ok(hits[0]!.snippets.length >= 1, 'snippets present');
    assert.ok(
      hits[0]!.snippets.some((snippet) => snippet.excerpt.includes('needleToken')),
      'snippet carries the matched text',
    );

    assert.deepEqual(store.search({ q: 'missingToken' }), [], 'no match, no hits');

    const byAdapter = store.search({ q: 'needleToken', adapterId: 'adapter-b' });
    assert.deepEqual(
      byAdapter.map((hit) => hit.sessionId),
      ['ses_synthetic2'],
    );
    const byCwd = store.search({ q: 'needleToken', cwd: '/workspace/proj-a' });
    assert.deepEqual(
      byCwd.map((hit) => hit.sessionId),
      ['ses_synthetic1'],
    );

    const recent = store.search({ q: '' });
    assert.deepEqual(
      recent.map((hit) => hit.sessionId),
      ['ses_synthetic2', 'ses_synthetic1'],
      'empty query lists most recent first',
    );
    assert.deepEqual(recent[0]!.snippets, []);
    assert.equal(recent[0]!.score, 0);

    store.deleteSession('ses_synthetic1');
    assert.deepEqual(
      store.search({ q: 'needleToken' }).map((hit) => hit.sessionId),
      ['ses_synthetic2'],
      'a deleted session leaves the index',
    );
    // Restore it for the persistence leg below.
    store.putSession(
      makeSession({
        id: 'ses_synthetic1',
        adapterId: 'adapter-a',
        cwd: '/workspace/proj-a',
        updatedAt: 3000,
      }),
    );
    store.append(promptItem(4, 'ses_synthetic1', 'needleToken returns after restore'));
  } finally {
    await store.close();
  }

  // Wipe the index rows directly, so the next open must rebuild them from the
  // retained log (the backfill path for a database that predates the index).
  const raw = openSqlDatabase(join(dir, 'dirijen.db'));
  raw.exec('DELETE FROM core_session_search; DELETE FROM core_search_chunks;');
  raw.close();

  const reopened = createStore(ctx, { dir });
  await reopened.load();
  try {
    const hits = reopened.search({ q: 'needleToken' });
    assert.ok(
      hits.some((hit) => hit.sessionId === 'ses_synthetic1'),
      'backfilled index finds the first session again',
    );
    assert.ok(
      hits.some((hit) => hit.sessionId === 'ses_synthetic2'),
      'backfilled index finds the second session again',
    );
  } finally {
    await reopened.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('search — a read-only store observes a live writer without a lock', async () => {
  const dir = await tmp();
  const ctx = createCtx({ quiet: true });
  const writer = createStore(ctx, { dir });
  await writer.load();
  try {
    writer.putSession(makeSession({ id: 'ses_synthetic1', updatedAt: 1000 }));
    writer.append(promptItem(1, 'ses_synthetic1', 'shared needleToken state'));

    const observer = createStore(ctx, { dir, readOnly: true });
    await observer.load();
    try {
      assert.equal(observer.readonly, true);
      assert.equal(observer.getSession('ses_synthetic1')?.id, 'ses_synthetic1');
      assert.deepEqual(
        observer.search({ q: 'needleToken' }).map((hit) => hit.sessionId),
        ['ses_synthetic1'],
        'search works while the writer holds the lock',
      );

      observer.putSession(makeSession({ id: 'ses_synthetic9' }));
      assert.equal(observer.getSession('ses_synthetic9'), undefined, 'observer putSession is a no-op');
      assert.equal(writer.getSession('ses_synthetic9'), undefined, 'the writer never saw it');

      observer.append(promptItem(2, 'ses_synthetic1', 'observerOnlyToken should not index'));
      assert.deepEqual(observer.search({ q: 'observerOnlyToken' }), [], 'observer append is a no-op');
    } finally {
      await observer.close();
    }

    // The writer is unaffected by the observer coming and going.
    writer.putSession(makeSession({ id: 'ses_synthetic3', updatedAt: 5000 }));
    assert.equal(writer.getSession('ses_synthetic3')?.id, 'ses_synthetic3');
    assert.deepEqual(
      writer.search({ q: 'needleToken' }).map((hit) => hit.sessionId),
      ['ses_synthetic1'],
    );
  } finally {
    await writer.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('recall digest — query window keeps neighbours and drops the rest', () => {
  const session = makeSession({
    id: 'ses_synthetic1',
    title: 'Digest subject',
    updatedAt: 1_700_000_000_000,
  });
  const messages = [
    message(1, 'user', 'first unrelated request'),
    message(2, 'assistant', 'first unrelated answer'),
    message(3, 'user', 'the needleToken question'),
    message(4, 'assistant', 'the needleToken answer'),
    message(5, 'user', 'later unrelated request'),
    message(6, 'assistant', 'later unrelated answer'),
  ];
  const digest = buildDigest(session, messages, { query: 'needleToken' });
  assert.match(digest.markdown, /# Digest subject/);
  assert.match(digest.markdown, /adapter-a/);
  assert.match(digest.markdown, /\/workspace\/proj-a/);
  assert.ok(digest.markdown.includes('the needleToken question'));
  assert.ok(digest.markdown.includes('the needleToken answer'));
  assert.ok(digest.markdown.includes('first unrelated answer'), 'the preceding neighbour is kept');
  assert.ok(digest.markdown.includes('later unrelated request'), 'the following neighbour is kept');
  assert.ok(!digest.markdown.includes('first unrelated request'), 'messages two away are dropped');
  assert.ok(!digest.markdown.includes('later unrelated answer'), 'messages two away are dropped');
  assert.equal(digest.truncated, false);
  assert.equal(digest.chars, digest.markdown.length);
  assert.equal(digest.title, 'Digest subject');
});

test('recall digest — lastTurns selects whole trailing turns', () => {
  const session = makeSession({ id: 'ses_synthetic1' });
  const messages = [
    message(1, 'user', 'earlier request alpha'),
    message(2, 'assistant', 'earlier answer alpha'),
    message(3, 'user', 'latest request beta'),
    message(4, 'assistant', 'latest answer beta'),
  ];
  const digest = buildDigest(session, messages, { lastTurns: 1 });
  assert.ok(digest.markdown.includes('latest request beta'));
  assert.ok(digest.markdown.includes('latest answer beta'));
  assert.ok(!digest.markdown.includes('alpha'), 'earlier turns are left out');
});

test('recall digest — tool lines, aroundSeq anchor, and the character budget', () => {
  const session = makeSession({ id: 'ses_synthetic1' });
  const toolMessage = message(2, 'assistant', '', [
    { type: 'text', text: 'editing now' },
    {
      type: 'tool_call',
      id: 'tool_1',
      name: 'edit_file',
      status: 'ok',
      title: 'src/a.ts',
      locations: [{ path: 'src/a.ts' }],
      input: { path: 'src/a.ts' },
    },
    { type: 'error', message: 'synthetic failure note' },
  ]);
  const around = buildDigest(
    session,
    [message(1, 'user', 'start'), toolMessage, message(3, 'user', 'afterwards')],
    { aroundSeq: 2 },
  );
  assert.match(around.markdown, /- tool edit_file\(src\/a\.ts\) -> ok/);
  assert.match(around.markdown, /- error: synthetic failure note/);
  assert.ok(around.markdown.includes('start'), 'aroundSeq keeps the preceding message');

  const longMessages = [message(1, 'user', 'x'.repeat(5000)), message(2, 'assistant', 'y'.repeat(5000))];
  const cramped = buildDigest(session, longMessages, { maxChars: 200 });
  assert.equal(cramped.truncated, true);
  assert.ok(cramped.markdown.includes('[truncated]'));
  assert.ok(cramped.markdown.length <= 200 + '\n…[truncated]'.length);
  assert.equal(cramped.chars, cramped.markdown.length);
});

test('recall abort — pre-aborted signal consumes rejected input without unhandled rejection', async () => {
  let unhandled: unknown;
  const onUnhandled = (reason: unknown) => {
    unhandled = reason;
  };
  process.on('unhandledRejection', onUnhandled);
  try {
    await assert.rejects(
      awaitWithSignal(Promise.reject(new Error('late input failure')), AbortSignal.abort()),
      (error: unknown) => error instanceof Error && error.name === 'AbortError',
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(unhandled, undefined);
  } finally {
    process.off('unhandledRejection', onUnhandled);
  }
});
