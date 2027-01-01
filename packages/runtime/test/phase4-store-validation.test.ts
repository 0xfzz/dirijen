/**
 * Phase 4 store/search/validation contracts: shared text/query helpers, session
 * predicates, store regex + delta indexing, and persisted-row validation parity.
 */
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createCtx } from '@dirijen/platform';
import type { AgentEvent, PendingAttention, Session, StreamItem } from '@dirijen/protocol';
import { firstIndexAfterSeq } from '../src/sequence.ts';
import { matches, matchesRecallConfig, matchesSessionSearchQuery } from '../src/session-filter.ts';
import { decodeAttentionRows, decodeSessionRows, decodeStreamItemRows } from '../src/store/rows.ts';
import { createStore } from '../src/store.ts';
import {
  decodePendingAttentionRecord,
  decodeSessionRecord,
  decodeStreamItemRecord,
  isPendingAttentionRecord,
  isSessionRecord,
  isStreamItemRecord,
  parseSessionRecord,
  parseStreamItemRecord,
  RecordValidationError,
} from '../src/store-validators.ts';
import {
  excerptAround,
  expandedQueryTerms,
  hasMeaningfulInput,
  patternQueryTerms,
  queryTerms,
  stringifyValue,
} from '../src/text.ts';

const tmp = (prefix: string) => mkdtemp(join(tmpdir(), prefix));

const makeSession = (overrides: Partial<Session> & { id: string }): Session => ({
  adapterId: 'adapter-a',
  parentSessionId: null,
  cwd: '/workspace',
  title: 'Synthetic session',
  state: 'idle',
  nativeId: null,
  forkFrom: null,
  commands: [],
  availableModes: [],
  availableEfforts: [],
  createdAt: 1,
  updatedAt: 1,
  lastSeq: 0,
  pendingAttention: [],
  generation: 0,
  preAuthorized: false,
  onNoAnswer: 'deny',
  preAuthorize: null,
  ...overrides,
});

test('shared text/query/sequence helpers consolidate divergent implementations', () => {
  assert.equal(stringifyValue('plain'), 'plain');
  assert.equal(stringifyValue(undefined), '');
  assert.equal(stringifyValue(null), '');
  assert.equal(stringifyValue(null, { nullText: 'None' }), 'None');
  assert.equal(stringifyValue({ a: 1 }), '{"a":1}');
  assert.equal(stringifyValue(10n), '10');
  const circular: Record<string, unknown> = {};
  circular['self'] = circular;
  assert.equal(stringifyValue(circular), '[object Object]');

  assert.equal(queryTerms('Hello hello a world').join('|'), 'hello|world');
  assert.equal(queryTerms('a1 b2 c3 d4 e5 f6 g7 h8 i9 j10 k11 l12 m13 n14').length, 12);
  assert.ok(expandedQueryTerms('needleToken foo_bar').includes('needle'));
  assert.ok(expandedQueryTerms('needleToken foo_bar').includes('token'));
  assert.ok(expandedQueryTerms('needleToken foo_bar').includes('foo'));
  assert.ok(expandedQueryTerms('needleToken foo_bar').includes('bar'));
  assert.deepEqual(patternQueryTerms('a word'), ['word']);
  assert.deepEqual(patternQueryTerms('a b'), ['a', 'b']);

  const long = `${'prefix '.repeat(30)}needle${' suffix'.repeat(30)}`;
  const snippet = excerptAround(long, ['needle']);
  assert.ok(snippet.startsWith('…') && snippet.endsWith('…'));
  assert.ok(snippet.includes('needle'));
  assert.ok(snippet.length <= 222);
  assert.equal(excerptAround('a   needle\tb\nc', ['needle']), 'a needle b c');
  assert.equal(excerptAround('needle first', []), 'needle first');

  assert.equal(hasMeaningfulInput({}), false);
  assert.equal(hasMeaningfulInput([]), false);
  assert.equal(hasMeaningfulInput([], { emptyArrayIsMeaningful: true }), true);
  assert.equal(hasMeaningfulInput(undefined), false);
  assert.equal(hasMeaningfulInput(null), true);

  const items = [{ seq: 1 }, { seq: 2 }, { seq: 4 }];
  assert.equal(firstIndexAfterSeq(items, 0), 0);
  assert.equal(firstIndexAfterSeq(items, 2), 2);
  assert.equal(firstIndexAfterSeq(items, 4), 3);
  const ringLike = { length: items.length, at: (index: number) => items[index] };
  assert.equal(firstIndexAfterSeq(ringLike, 2), 2);
});

test('session predicates agree across filter, search, and recall candidate paths', () => {
  const session = makeSession({
    id: 's1',
    adapterId: 'a1',
    cwd: '/work/proj/',
    state: 'blocked',
    pendingAttention: [],
    parentSessionId: null,
  });
  assert.equal(matches(session, { adapterId: 'a1', state: ['blocked'], needingAttention: true }), true);
  assert.equal(matches(session, { parentSessionId: 'other' }), false);

  assert.equal(matchesSessionSearchQuery(session, { adapterId: 'a2', cwd: '/work/proj' }), false);
  assert.equal(matchesSessionSearchQuery(session, { cwd: '/work/proj' }), false);
  assert.equal(matchesSessionSearchQuery(session, { cwd: '/work/proj' }, { normalizeCwd: true }), true);
  assert.equal(
    matchesSessionSearchQuery(session, { cwd: '/work/proj', scope: 'workspace' }, { useScope: true }),
    true,
  );
  assert.equal(matchesSessionSearchQuery(session, { excludeSessionId: 's1' }, { normalizeCwd: true }), false);

  assert.equal(
    matchesRecallConfig(
      session,
      { include: { adapterIds: ['a1'] } },
      { currentCwd: '/work', scope: 'workspace' },
    ),
    true,
  );
  assert.equal(
    matchesRecallConfig(session, { exclude: { sessionIds: ['s1'] } }, { currentCwd: '/work', scope: 'all' }),
    false,
  );
  assert.equal(
    matchesRecallConfig(session, {}, { currentCwd: '/work', scope: 'all', skipSessionId: 's1' }),
    false,
  );
  assert.equal(matchesRecallConfig(session, {}, { currentCwd: '/other', scope: 'cwd' }), false);
});

test('store search — regex mode works like recall and delta chunks coalesce then index', async () => {
  const dir = await tmp('dirijen-phase4-search-');
  const ctx = createCtx({ quiet: true });
  const store = createStore(ctx, { dir });
  await store.load();
  try {
    store.putSession(makeSession({ id: 's1', adapterId: 'a1', cwd: '/workspace/proj', updatedAt: 200 }));
    store.putSession(makeSession({ id: 's2', adapterId: 'a2', cwd: '/workspace/other', updatedAt: 100 }));
    store.append({
      stream: 'runtime',
      seq: 1,
      at: 1,
      sessionId: 's1',
      event: { type: 'prompt.submitted', sessionId: 's1', turnId: 'turn_1', text: 'needle cache query' },
    });
    store.append({
      stream: 'agent',
      seq: 2,
      at: 2,
      sessionId: 's1',
      adapterId: 'a1',
      parentSessionId: null,
      turnId: 'turn_1',
      event: { type: 'text.delta', text: 'delta part one ' },
    });
    store.append({
      stream: 'agent',
      seq: 3,
      at: 3,
      sessionId: 's1',
      adapterId: 'a1',
      parentSessionId: null,
      turnId: 'turn_1',
      event: { type: 'text.delta', text: 'delta part two' },
    });
    store.append({
      stream: 'agent',
      seq: 4,
      at: 4,
      sessionId: 's1',
      adapterId: 'a1',
      parentSessionId: null,
      turnId: 'turn_1',
      event: { type: 'thinking.delta', text: 'thought chunk' },
    });
    store.append({
      stream: 'agent',
      seq: 5,
      at: 5,
      sessionId: 's1',
      adapterId: 'a1',
      parentSessionId: null,
      turnId: 'turn_1',
      event: { type: 'turn.completed', stopReason: 'end_turn' },
    });
    store.append({
      stream: 'runtime',
      seq: 6,
      at: 6,
      sessionId: 's2',
      event: { type: 'prompt.submitted', sessionId: 's2', turnId: 'turn_1', text: 'needle cache elsewhere' },
    });

    const keyword = store.search({ q: 'needle cache' });
    const regex = store.search({ q: '', mode: 'regex', pattern: 'needle\\s+cache' });
    assert.deepEqual(keyword.map((hit) => hit.sessionId).sort(), ['s1', 's2']);
    assert.deepEqual(regex.map((hit) => hit.sessionId).sort(), ['s1', 's2']);
    assert.ok(regex[0]?.snippets[0]?.excerpt.includes('needle cache'));
    assert.deepEqual(store.search({ q: '', mode: 'regex', pattern: 'absent-token' }), []);
    assert.deepEqual(
      store
        .search({ q: '', mode: 'regex', pattern: 'needle\\s+cache', cwd: '/workspace/other' })
        .map((hit) => hit.sessionId),
      ['s2'],
    );
    assert.throws(
      () => store.search({ q: '', mode: 'regex', pattern: '(a+)+' }),
      (error: unknown) => (error as { code?: string }).code === 'INVALID_STATE',
    );

    // Coalesced deltas became searchable chunks. Quick search covers prompts and
    // replies; thinking and tool text are for regex search.
    assert.ok(store.search({ q: 'delta part two' }).some((hit) => hit.sessionId === 's1'));
    assert.deepEqual(store.search({ q: 'thought chunk' }), []);
    assert.ok(
      store.search({ q: '', mode: 'regex', pattern: 'thought chunk' }).some((hit) => hit.sessionId === 's1'),
    );
    assert.equal(store.search({ mode: 'keyword', q: '' }).length, 2, 'empty query lists recent sessions');
  } finally {
    await store.close();
    await rm(dir, { recursive: true, force: true });
  }
});

const fullSession = (): Record<string, unknown> => ({
  id: 'ses_full',
  adapterId: 'a1',
  parentSessionId: null,
  cwd: '/workspace',
  title: 'Full session',
  state: 'idle',
  nativeId: 'native-1',
  adopted: true,
  forkFrom: 'native-0',
  mcpServers: [
    {
      name: 'srv',
      transport: 'stdio',
      command: 'srv',
      args: ['--x'],
      env: [{ name: 'K', value: 'V' }],
      url: 'https://example.com',
    },
  ],
  mcpStatus: [
    {
      name: 'srv',
      status: 'connected',
      source: 'runtime',
      transport: 'stdio',
      target: 'srv',
      scope: 'user',
      tools: ['t'],
      error: 'none',
    },
  ],
  commands: [{ name: 'cmd', description: 'desc', input: { hint: 'hint' } }],
  model: 'm1',
  activeModel: 'm2',
  permissionMode: 'ask',
  availableModes: [{ id: 'ask', name: 'Ask', detail: 'detail' }],
  modeCurrent: 'ask',
  effort: 'high',
  activeEffort: 'high',
  availableEfforts: [{ id: 'high', name: 'High' }],
  usage: {
    inputTokens: 1,
    outputTokens: 2,
    cachedInputTokens: 3,
    cacheWriteTokens: 4,
    reasoningTokens: 5,
    costUsd: 0.5,
    contextTokens: 6,
    contextWindow: 7,
  },
  quota: [
    {
      status: 'allowed',
      limitType: 'five_hour',
      windowSeconds: 18_000,
      usedPercent: 10,
      resetsAt: 99,
      disabled: false,
    },
  ],
  createdAt: 10,
  updatedAt: 20,
  lastSeq: 30,
  pendingAttention: ['att_1'],
  generation: 2,
  error: 'none',
  preAuthorized: true,
  onNoAnswer: 'allow_once',
  preAuthorize: { allow: ['a'], deny: ['b'] },
  configOptions: [
    {
      id: 'thinking',
      name: 'Thinking',
      category: 'thought',
      type: 'select',
      current: 'high',
      choices: [{ value: 'high', name: 'High', detail: 'detail' }],
    },
  ],
  suggestions: ['next'],
});

const fullRecallItem = (): StreamItem =>
  ({
    stream: 'runtime',
    seq: 7,
    at: 7,
    sessionId: 'ses_full',
    event: {
      type: 'recall.applied',
      sessionId: 'ses_full',
      turnId: 'turn_1',
      query: 'needle',
      scope: 'workspace',
      references: [
        {
          sessionId: 'ses_src',
          title: 'Source',
          adapterId: 'a1',
          updatedAt: 5,
          view: 'adaptive',
          pointers: [
            {
              sessionId: 'ses_src',
              view: 'full',
              startLine: 1,
              endLine: 3,
              projectionHeadSeq: 4,
              source: 'native:a1',
              seqRange: { start: 1, end: 2 },
              blockIds: ['b1'],
            },
          ],
          tokens: 10,
          digestHash: 'abcd1234',
          truncated: false,
          source: 'native:a1',
        },
      ],
      latencyMs: 12,
      redactionCount: 1,
      injected: true,
      context: 'context',
    },
  }) as StreamItem;

test('store validators — optional protocol fields, typed parse errors, and recall/session row parity', () => {
  const sessionPayload = fullSession();
  assert.equal(isSessionRecord(sessionPayload), true);
  const parsed = parseSessionRecord(sessionPayload);
  assert.equal(parsed.ok, true);
  if (parsed.ok) {
    assert.equal(parsed.value.id, 'ses_full');
    assert.equal(parsed.value.adopted, true);
    assert.deepEqual(parsed.value.configOptions?.[0]?.choices?.[0]?.detail, 'detail');
  }
  const decoded = decodeSessionRecord(sessionPayload);
  assert.equal(decoded?.adopted, true);
  assert.equal(decoded?.suggestions?.[0], 'next');

  const invalid = parseSessionRecord({
    ...sessionPayload,
    usage: { ...(sessionPayload['usage'] as object), costUsd: null },
  });
  assert.equal(invalid.ok, false);
  if (!invalid.ok) {
    assert.ok(invalid.error instanceof RecordValidationError);
    assert.equal(invalid.error.code, 'INVALID_RECORD');
    assert.ok(invalid.error.issues.some((issue) => issue.path.includes('usage')));
  }
  assert.equal(
    isSessionRecord({ ...sessionPayload, mcpStatus: [{ name: 'x', status: 'bogus', source: 'runtime' }] }),
    false,
  );
  assert.equal(
    isSessionRecord({
      ...sessionPayload,
      configOptions: [{ id: 'x', name: 'X', category: 'bogus', type: 'text', current: 'a' }],
    }),
    false,
  );
  assert.equal(isPendingAttentionRecord({ request: { id: 'r1' }, phase: 'pending' }), false);
  assert.equal(decodePendingAttentionRecord({ request: { id: 'r1' }, phase: 'pending' }), undefined);

  const recallItem = fullRecallItem();
  assert.equal(isStreamItemRecord(recallItem), true);
  const decodedRecall = decodeStreamItemRecord(recallItem);
  assert.equal(decodedRecall?.stream, 'runtime');
  if (decodedRecall?.stream === 'runtime' && decodedRecall.event.type === 'recall.applied') {
    assert.equal(decodedRecall.event.references[0]?.source, 'native:a1');
    assert.equal(decodedRecall.event.references[0]?.pointers[0]?.blockIds?.[0], 'b1');
  }
  const malformedRecall = parseStreamItemRecord({
    ...recallItem,
    event: {
      ...(recallItem as Extract<StreamItem, { stream: 'runtime' }>).event,
      references: [
        {
          sessionId: 's',
          adapterId: 'a',
          updatedAt: 0,
          view: 'brief',
          pointers: [],
          tokens: 0,
          truncated: false,
        },
      ],
    },
  });
  assert.equal(malformedRecall.ok, false);
  if (!malformedRecall.ok) {
    assert.ok(malformedRecall.error.issues.length > 0);
    assert.ok(malformedRecall.error.message.includes('stream-item'));
  }

  const validToolEvent: AgentEvent = {
    type: 'tool.call',
    id: 't1',
    name: 'read',
    input: { file_path: '/workspace/a.ts' },
    activity: {
      operation: 'read',
      label: 'Read',
      subject: { type: 'file', path: '/workspace/a.ts', line: 1, endLine: 2 },
      facts: [{ label: 'size', value: '1', mono: true }],
      changes: [{ path: '/workspace/a.ts', change: 'edit', addedLines: 1, removedLines: 0 }],
      content: [
        { type: 'media', media: { mediaType: 'image/png', name: 'x.png', data: 'AAAA' } },
        { type: 'media', mediaId: 'a'.repeat(64), mediaType: 'image/png', bytes: 3 },
        { type: 'text', text: 'hello' },
      ],
      error: 'none',
      nativeName: 'Read',
    },
  };
  const validToolItem: StreamItem = {
    stream: 'agent',
    seq: 8,
    at: 8,
    sessionId: 'ses_full',
    adapterId: 'a1',
    parentSessionId: null,
    event: validToolEvent,
  };
  assert.equal(isStreamItemRecord(validToolItem), true);
  const badToolItem = {
    ...validToolItem,
    event: { ...validToolEvent, activity: { ...validToolEvent.activity, operation: 'bogus' } },
  };
  const badTool = parseStreamItemRecord(badToolItem);
  assert.equal(badTool.ok, false);
  if (!badTool.ok) assert.ok(badTool.error.issues.some((issue) => issue.path.includes('activity')));

  // Persisted rows decode in parity with the store row helpers.
  const attention: PendingAttention = {
    request: {
      id: 'att_1',
      sessionId: 'ses_full',
      generation: 1,
      kind: 'question',
      title: 'Ask',
      createdAt: 1,
      canDefer: false,
      behaviour: 'blocking',
    },
    phase: 'pending',
  };
  assert.equal(decodePendingAttentionRecord(JSON.parse(JSON.stringify(attention)))?.request.id, 'att_1');

  const warnings: string[] = [];
  const sessions = decodeSessionRows(
    [
      { data_json: JSON.stringify(sessionPayload) },
      { data_json: '{corrupt' },
      { data_json: JSON.stringify({ wrong: true }) },
    ],
    (message) => warnings.push(message),
  );
  assert.deepEqual(
    sessions.map(([id]) => id),
    ['ses_full'],
  );
  assert.equal(warnings.length, 2);
  assert.ok(warnings.every((warning) => warning.startsWith('skipping malformed SQLite session row')));

  const attentionWarnings: string[] = [];
  const decodedAttention = decodeAttentionRows(
    [
      { data_json: JSON.stringify(attention) },
      { data_json: JSON.stringify({ request: { id: 'r1' }, phase: 'pending' }) },
    ],
    (message) => attentionWarnings.push(message),
  );
  assert.equal(decodedAttention.length, 1);
  assert.equal(attentionWarnings.length, 1);

  const eventWarnings: string[] = [];
  const events = decodeStreamItemRows(
    [{ data_json: JSON.stringify(recallItem) }, { data_json: JSON.stringify({ bad: true }) }],
    (message) => eventWarnings.push(message),
  );
  assert.equal(events.length, 1);
  assert.equal(eventWarnings.length, 1);
  assert.ok(eventWarnings[0]?.startsWith('skipping malformed SQLite event row'));
});
