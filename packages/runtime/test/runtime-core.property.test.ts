import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createCtx, createDefaultSqlDriver } from '@dirijen/platform';
import { type AgentAdapter, CONTRACT_VERSION, type Message, type StreamItem } from '@dirijen/protocol';
import * as fc from 'fast-check';
import { createBus } from '../src/bus.ts';
import { canTransition, transition } from '../src/fsm.ts';
import { createPolicy } from '../src/policy.ts';
import { buildDigest } from '../src/recall.ts';
import { createRegistry } from '../src/registry.ts';
import { RingBuffer } from '../src/ring-buffer.ts';
import { createModelCatalog } from '../src/sessions/session/models.ts';
import { createStore } from '../src/store.ts';
import { migrateLegacyState } from '../src/store-migrate.ts';
import {
  decodePendingAttentionRecord,
  decodeSessionRecord,
  decodeStreamItemRecord,
  isPendingAttentionRecord,
  isSessionRecord,
  isStreamItemRecord,
} from '../src/store-validators.ts';
import { createProjector, project } from '../src/transcript.ts';
import { fcParams } from './setup-fc.ts';

test('property: RingBuffer matches reference bounded queue across push, shift, at, iter, and clear', async () => {
  const opArb = fc.oneof(
    fc.record({ kind: fc.constant('push' as const), val: fc.integer() }),
    fc.constant({ kind: 'shift' as const }),
    fc.record({ kind: fc.constant('at' as const), idx: fc.integer({ min: -10, max: 10 }) }),
    fc.constant({ kind: 'clear' as const }),
  );

  await fc.assert(
    fc.property(fc.integer({ min: 1, max: 8 }), fc.array(opArb, { maxLength: 40 }), (cap, ops) => {
      const rb = new RingBuffer<number>(cap);
      const ref: number[] = [];

      for (const op of ops) {
        if (op.kind === 'push') {
          const expectedEvicted = ref.length >= cap ? ref.shift() : undefined;
          ref.push(op.val);
          assert.equal(rb.push(op.val), expectedEvicted);
        } else if (op.kind === 'shift') {
          assert.equal(rb.shift(), ref.shift());
        } else if (op.kind === 'at') {
          const resolved = op.idx < 0 ? ref.length + op.idx : op.idx;
          const expected = resolved >= 0 && resolved < ref.length ? ref[resolved] : undefined;
          assert.equal(rb.at(op.idx), expected);
        } else {
          ref.length = 0;
          rb.clear();
        }
        assert.equal(rb.size, ref.length);
        assert.equal(rb.length, ref.length);
        assert.deepEqual([...rb], ref);
        assert.deepEqual(rb.toArray(), ref);
      }
    }),
    fcParams,
  );
});

test('property: store-validators enforce full session, attention, and stream shapes', async () => {
  await fc.assert(
    fc.property(fc.anything(), (value) => {
      assert.equal(typeof isSessionRecord(value), 'boolean');
      assert.equal(typeof isStreamItemRecord(value), 'boolean');
      assert.equal(typeof isPendingAttentionRecord(value), 'boolean');
    }),
    fcParams,
  );

  const validSession = {
    id: 'ses_1',
    adapterId: 'a1',
    parentSessionId: null,
    cwd: '/workspace',
    state: 'idle',
    nativeId: null,
    forkFrom: null,
    commands: [],
    availableModes: [],
    availableEfforts: [],
    createdAt: 1,
    updatedAt: 2,
    lastSeq: 0,
    pendingAttention: [],
    generation: 1,
    preAuthorized: false,
    onNoAnswer: 'deny',
    preAuthorize: null,
  };
  assert.equal(isSessionRecord(validSession), true);
  assert.equal(isSessionRecord({ ...validSession, commands: 'not-an-array' }), false);
  assert.equal(isSessionRecord({ ...validSession, availableModes: [{}] }), false);
  assert.equal(isSessionRecord({ ...validSession, parentSessionId: undefined }), false);
  assert.equal(isSessionRecord({ ...validSession, preAuthorize: { allow: [1], deny: [] } }), false);
  assert.equal(
    isSessionRecord({ ...validSession, mcpStatus: [{ name: 'm', status: 'bogus', source: 'runtime' }] }),
    false,
  );

  const decodedLegacy = decodeSessionRecord({
    ...validSession,
    commands: undefined,
    forkFrom: undefined,
    parentSessionId: undefined,
    lastSeq: undefined,
    handoffFrom: { legacy: true },
  });
  assert.ok(decodedLegacy);
  assert.deepEqual(decodedLegacy.commands, []);
  assert.equal(decodedLegacy.forkFrom, null);
  assert.equal(decodedLegacy.parentSessionId, null);
  assert.equal(decodedLegacy.lastSeq, 0);
  assert.equal('handoffFrom' in decodedLegacy, false);

  const validItem = {
    seq: 1,
    stream: 'agent',
    at: 10,
    sessionId: 'ses_1',
    adapterId: 'a1',
    parentSessionId: null,
    event: { type: 'text.delta', text: 'hi' },
  };
  assert.equal(isStreamItemRecord(validItem), true);
  assert.equal(isStreamItemRecord({ ...validItem, event: { type: 'text.delta' } }), false);
  assert.equal(isStreamItemRecord({ ...validItem, seq: Number.NaN }), false);
  assert.equal(isStreamItemRecord({ seq: 1, stream: 'runtime', at: 1, sessionId: null, event: {} }), false);
  assert.equal(isStreamItemRecord({ ...validItem, parentSessionId: undefined }), false);
  const decodedLegacyItem = decodeStreamItemRecord({ ...validItem, parentSessionId: undefined });
  assert.ok(decodedLegacyItem);
  assert.equal(decodedLegacyItem.stream, 'agent');
  if (decodedLegacyItem.stream === 'agent') {
    assert.equal(decodedLegacyItem.parentSessionId, null);
  }

  const attentionRequest = {
    id: 'r1',
    sessionId: 's1',
    generation: 1,
    kind: 'permission',
    title: 'Allow?',
    createdAt: 1,
    canDefer: false,
  };
  assert.equal(isPendingAttentionRecord({ request: attentionRequest, phase: 'pending' }), true);
  assert.equal(isPendingAttentionRecord({ request: { id: 'r1', sessionId: 's1' }, phase: 'pending' }), false);
  assert.equal(
    isPendingAttentionRecord({
      request: attentionRequest,
      phase: 'answered',
      outcome: { type: 'selected' },
    }),
    false,
  );
  assert.equal(isPendingAttentionRecord({ request: attentionRequest, phase: 'bogus' }), false);
  const legacyAttention = decodePendingAttentionRecord({
    request: { ...attentionRequest, canDefer: undefined },
    phase: 'pending',
  });
  assert.ok(legacyAttention);
  assert.equal(legacyAttention.request.canDefer, false);
});

test('property: transition strict throws on illegal moves while lenient invokes onIllegal', () => {
  const illegalMsg: string[] = [];
  assert.throws(
    () => transition('idle', 'blocked', { strict: true }),
    /illegal lifecycle transition idle -> blocked/,
  );
  const result = transition('idle', 'blocked', {
    strict: false,
    onIllegal: (m) => illegalMsg.push(m),
  });
  assert.equal(result, 'blocked');
  assert.equal(illegalMsg.length, 1);
  assert.equal(canTransition('idle', 'blocked'), false);
});

test('policy coerces error shapes cleanly and registry rejects contract mismatches', async () => {
  const policy = createPolicy();
  assert.throws(() => policy.add(['not-an-object'], 'test'), /a rule must be an object/);
  assert.throws(
    () => policy.add([{ action: 'allow_once', match: 'bad-match' }], 'test'),
    /must be an object/,
  );

  const registry = createRegistry();
  const base: AgentAdapter = {
    contract: CONTRACT_VERSION,
    id: 'ok',
    name: 'OK',
    tier: 'T0',
    capabilities: { streaming: false, resume: false, mcp: false, images: false },
    auth: { allowed: ['none'], orchestratorConsumerOAuth: 'allowed', requiresUnmodifiedBinary: false },
    attention: {
      structured: false,
      kinds: [],
      outcomes: [],
      persistence: 'none',
      policyBinding: false,
      policyIntercept: false,
    },
    probe: async () => ({ installed: true, binary: 'ok', version: '1', auth: { state: 'unknown' } }),
    async *run() {},
  };
  assert.throws(
    () =>
      registry.register({
        ...base,
        // @ts-expect-error runtime version guard receives an unsupported contract major
        contract: 999,
      }),
    /declares contract=999/,
  );
  assert.throws(() => registry.register({ ...base, id: '' }), /declares contract=/);
  registry.register(base);
  assert.equal(registry.has('ok'), true);
  assert.deepEqual(registry.ids(), ['ok']);

  // ModelCatalog.assertKnown catches error from unregistered adapter and stays permissive
  const catalog = createModelCatalog({ ctx: createCtx(), registry });
  await catalog.assertKnown('missing-adapter', 'm1');
  assert.equal(registry.unregister('ok'), true);
});

test('a listed catalogue without names takes the names a session start reports', async () => {
  const registry = createRegistry();
  registry.register({
    id: 'bare',
    name: 'Bare',
    contract: CONTRACT_VERSION,
    models: async () => [{ id: 'p/one' }, { id: 'p/two', name: 'Listed Two' }, { id: 'p/three' }],
  } as unknown as AgentAdapter);
  const catalog = createModelCatalog({ ctx: createCtx(), registry });
  await catalog.list('bare');
  catalog.learn('bare', [
    { id: 'p/one', name: 'Vendor/One' },
    { id: 'p/two', name: 'Learned Two' },
  ]);
  assert.deepEqual(await catalog.list('bare'), [
    { id: 'p/one', name: 'Vendor/One' },
    { id: 'p/two', name: 'Listed Two' },
    { id: 'p/three' },
  ]);
});

test('recall buildDigest covers stringify, inputField, toolTarget, searchableText, and renderBlock variants', () => {
  const circular: Record<string, unknown> = {};
  circular['self'] = circular;

  const session = {
    id: 's_rec',
    adapterId: 'a1',
    parentSessionId: null,
    cwd: '/w',
    title: 'Recall test',
    state: 'idle' as const,
    createdAt: 0,
    updatedAt: 0,
    nativeId: null,
    pendingAttention: [],
    commands: [],
    forkFrom: null,
    generation: 1,
    availableModes: [],
    availableEfforts: [],
    lastSeq: 0,
    preAuthorized: false,
    onNoAnswer: 'deny' as const,
    preAuthorize: null,
  };
  const messages: Message[] = [
    {
      id: 'm1',
      sessionId: 's_rec',
      seq: 1,
      at: 0,
      role: 'assistant',
      blocks: [
        { type: 'thinking', text: 'pondering deeply' },
        {
          type: 'tool_call',
          id: 't1',
          name: 'read',
          status: 'ok',
          locations: [{ path: '/a/loc.ts' }],
          input: { path: '/a/file.ts', extra: undefined },
        },
        {
          type: 'tool_call',
          id: 't2',
          name: 'circ',
          status: 'ok',
          input: { path: circular },
        },
        {
          type: 'tool_call',
          id: 't3',
          name: 'emptyIn',
          status: 'ok',
          input: 'raw-string-input',
        },
        {
          type: 'tool_call',
          id: 't4',
          name: 'unmatchedIn',
          status: 'ok',
          input: { unrelated: 1 },
        },
        { type: 'error', message: 'boom-err' },
        { type: 'diff', path: 'foo.ts', unified: '+line' },
      ],
    },
  ];
  const digest = buildDigest(session, messages, { query: 'boom-err' });
  assert.match(digest.markdown, /\[thinking\] pondering deeply/);
  assert.match(digest.markdown, /- tool read\(\/a\/loc\.ts\) -> ok/);
  assert.match(digest.markdown, /- error: boom-err/);
  assert.match(digest.markdown, /- \[diff\]/);
});

test('bus matches filters turnId on runtime items and close() terminates active subscribers', async () => {
  const bus = createBus({ now: () => 1 });
  bus.publishRuntime({ type: 'session.closed', sessionId: 's1' }, 's1');
  assert.equal(bus.history({ turnId: 'turn_1' }).length, 0);
  assert.equal(bus.items().length, 1);
  assert.equal(bus.lastSeq(), 1);
  assert.equal(bus.subscriberCount(), 0);

  const sub = bus.subscribe();
  const iter = sub[Symbol.asyncIterator]();
  const nextPromise = iter.next();
  bus.close();
  const step = await nextPromise;
  assert.equal(step.done, true);
});

test('transcript projector covers tool.progress/result out-of-order, mergeUsage, compaction, tasks/subagents, plan, reset', () => {
  const items: StreamItem[] = [
    {
      seq: 0,
      at: 0,
      stream: 'runtime',
      sessionId: 's1',
      event: { type: 'prompt.submitted', sessionId: 's1', turnId: 't1', text: 'hi' },
    },
    // openCompaction iterates user message text block (no compaction block yet) and exits loops normally (transcript.ts:148-150)
    {
      seq: 0.5,
      at: 0,
      stream: 'agent',
      sessionId: 's1',
      adapterId: 'a1',
      parentSessionId: null,
      turnId: 't1',
      event: { type: 'compaction', status: 'completed' },
    },
    {
      seq: 1,
      at: 1,
      stream: 'agent',
      sessionId: 's1',
      adapterId: 'a1',
      parentSessionId: null,
      turnId: 't1',
      event: { type: 'usage', inputTokens: 5 },
    },
    {
      seq: 2,
      at: 2,
      stream: 'agent',
      sessionId: 's1',
      adapterId: 'a1',
      parentSessionId: null,
      turnId: 't1',
      event: { type: 'usage', outputTokens: 7 },
    },
    {
      seq: 3,
      at: 3,
      stream: 'agent',
      sessionId: 's1',
      adapterId: 'a1',
      parentSessionId: null,
      turnId: 't1',
      event: { type: 'compaction', status: 'started' },
    },
    {
      seq: 4,
      at: 4,
      stream: 'agent',
      sessionId: 's1',
      adapterId: 'a1',
      parentSessionId: null,
      turnId: 't1',
      event: { type: 'compaction', status: 'completed' },
    },
    // openCompaction scans non-compaction blocks when finding no compaction in newest message (transcript.ts:148)
    {
      seq: 4.5,
      at: 4,
      stream: 'agent',
      sessionId: 's1',
      adapterId: 'a1',
      parentSessionId: null,
      turnId: 't1',
      event: { type: 'text.delta', text: 'between' },
    },
    // openCompaction scans past 'between', then hits 'completed' -> undefined, opens fresh compaction block
    {
      seq: 5,
      at: 5,
      stream: 'agent',
      sessionId: 's1',
      adapterId: 'a1',
      parentSessionId: null,
      turnId: 't1',
      event: { type: 'compaction', status: 'failed' },
    },
    // tool.progress before tool.call
    {
      seq: 6,
      at: 6,
      stream: 'agent',
      sessionId: 's1',
      adapterId: 'a1',
      parentSessionId: null,
      turnId: 't1',
      event: { type: 'tool.progress', id: 'tool_orphan', output: 'chunk1' },
    },
    // tool.call with empty object vs meaningful string input (transcript.ts:225-226)
    {
      seq: 7,
      at: 7,
      stream: 'agent',
      sessionId: 's1',
      adapterId: 'a1',
      parentSessionId: null,
      turnId: 't1',
      event: { type: 'tool.call', id: 'tool_orphan', name: 'bash', input: {} },
    },
    {
      seq: 7.5,
      at: 7,
      stream: 'agent',
      sessionId: 's1',
      adapterId: 'a1',
      parentSessionId: null,
      turnId: 't1',
      event: { type: 'tool.call', id: 'tool_orphan', name: 'bash', input: 'meaningful-str' },
    },
    {
      seq: 8,
      at: 8,
      stream: 'agent',
      sessionId: 's1',
      adapterId: 'a1',
      parentSessionId: null,
      turnId: 't1',
      event: { type: 'tool.result', id: 'tool_orphan', status: 'ok', result: 'done' },
    },
    // tool.result with NO prior call
    {
      seq: 9,
      at: 9,
      stream: 'agent',
      sessionId: 's1',
      adapterId: 'a1',
      parentSessionId: null,
      turnId: 't1',
      event: { type: 'tool.result', id: 'res_only', status: 'failed', title: 'DirectResult' },
    },
    // task started + finished + extra finished hitting non-running last fallback
    {
      seq: 10,
      at: 10,
      stream: 'agent',
      sessionId: 's1',
      adapterId: 'a1',
      parentSessionId: null,
      turnId: 't1',
      event: { type: 'task.started', taskId: 'tk1', title: 'sleep 1' },
    },
    {
      seq: 11,
      at: 11,
      stream: 'agent',
      sessionId: 's1',
      adapterId: 'a1',
      parentSessionId: null,
      turnId: 't1',
      event: { type: 'task.finished', taskId: 'tk1', status: 'ok' },
    },
    {
      seq: 12,
      at: 12,
      stream: 'agent',
      sessionId: 's1',
      adapterId: 'a1',
      parentSessionId: null,
      turnId: 't1',
      event: { type: 'task.finished', taskId: 'tk1', status: 'failed' },
    },
    // subagent started + finished
    {
      seq: 13,
      at: 13,
      stream: 'agent',
      sessionId: 's1',
      adapterId: 'a1',
      parentSessionId: null,
      turnId: 't1',
      event: { type: 'subagent.started', agentId: 'sub1', title: 'Sub' },
    },
    {
      seq: 14,
      at: 14,
      stream: 'agent',
      sessionId: 's1',
      adapterId: 'a1',
      parentSessionId: null,
      turnId: 't1',
      event: { type: 'subagent.finished', agentId: 'sub1', status: 'ok' },
    },
    // plan + retry + compaction open block followed by text block then closing compaction (transcript.ts:148, 213, 452)
    {
      seq: 15,
      at: 15,
      stream: 'agent',
      sessionId: 's1',
      adapterId: 'a1',
      parentSessionId: null,
      turnId: 't1',
      event: { type: 'retry', attempt: 1, reason: 'rate limit', willRetry: true },
    },
    {
      seq: 16,
      at: 16,
      stream: 'agent',
      sessionId: 's1',
      adapterId: 'a1',
      parentSessionId: null,
      turnId: 't1',
      event: { type: 'compaction', status: 'started' },
    },
    {
      seq: 17,
      at: 17,
      stream: 'agent',
      sessionId: 's1',
      adapterId: 'a1',
      parentSessionId: null,
      turnId: 't1',
      event: { type: 'text.delta', text: 'after compaction' },
    },
    {
      seq: 18,
      at: 18,
      stream: 'agent',
      sessionId: 's1',
      adapterId: 'a1',
      parentSessionId: null,
      turnId: 't1',
      event: { type: 'compaction', status: 'completed' },
    },
    {
      seq: 19,
      at: 19,
      stream: 'agent',
      sessionId: 's1',
      adapterId: 'a1',
      parentSessionId: null,
      turnId: 't1',
      event: { type: 'plan', title: 'Steps', steps: [{ title: 'One', status: 'pending' }] },
    },
    {
      seq: 20,
      at: 20,
      stream: 'runtime',
      sessionId: 's1',
      event: { type: 'attention.expired', sessionId: 's1', requestId: 'r_exp' },
    },
    // rollback prunes subagent & task indices cleanly
    {
      seq: 21,
      at: 21,
      stream: 'runtime',
      sessionId: 's1',
      event: { type: 'session.rolledBack', sessionId: 's1', turnId: 't1' },
    },
  ];

  const projected = project(items);
  assert.equal(projected.length, 0);

  const p = createProjector();
  for (const item of items.slice(0, 20)) p.apply(item);
  assert.equal(p.messages().length, 2);
  p.reset();
  assert.equal(p.lastSeq, 0);
  assert.equal(p.messages().length, 0);
});

test('store & store-migrate cover legacy migration, malformed rows, FTS fallbacks, backfill, lock errors, and close flush', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-store-cov-'));
  const ctx = createCtx();
  try {
    // 1. Legacy migration (sessions.json, corrupt attention.json first to cover readLegacyJson catch, then valid)
    const legacyDir = join(dir, 'legacy');
    await mkdir(legacyDir, { recursive: true });
    await writeFile(join(legacyDir, 'attention.json'), 'not-json{');
    const badLegacyStore = createStore(ctx, { dir: legacyDir, retain: 2 });
    await badLegacyStore.load();
    await badLegacyStore.close();

    await writeFile(
      join(legacyDir, 'attention.json'),
      JSON.stringify([
        { bad: true },
        {
          phase: 'pending',
          request: {
            id: 'att_1',
            sessionId: 'ses_leg',
            generation: 1,
            kind: 'permission',
            title: 'Legacy',
            createdAt: 1,
          },
        },
      ]),
    );
    await writeFile(
      join(legacyDir, 'events.ndjson'),
      [
        '',
        '{corrupt json',
        JSON.stringify({ seq: 'bad' }),
        JSON.stringify({
          seq: 1,
          at: 1,
          stream: 'agent',
          sessionId: 'ses_leg',
          adapterId: 'a1',
          turnId: 't1',
          event: { type: 'error', message: 'indexed error text' },
        }),
        JSON.stringify({
          seq: 2,
          at: 2,
          stream: 'agent',
          sessionId: 'ses_leg',
          adapterId: 'a1',
          turnId: 't1',
          event: { type: 'session.info', title: 'Legacy Info Title' },
        }),
      ].join('\n'),
    );
    // overwrite sessions.json with valid legacy session carrying removed field
    await writeFile(
      join(legacyDir, 'sessions.json'),
      JSON.stringify([
        {
          id: 'ses_leg',
          adapterId: 'a1',
          cwd: '/leg/cwd',
          title: 'Legacy Title',
          state: 'idle',
          createdAt: 1,
          updatedAt: 1,
          nativeId: null,
          pendingAttention: [],
          generation: 1,
          [`${'hand'}offFrom`]: 'old',
        },
      ]),
    );

    const legacyStore = createStore(ctx, { dir: legacyDir, retain: 2 });
    await legacyStore.load();
    assert.equal(legacyStore.allSessions().length, 1);
    assert.equal(legacyStore.getRequest('att_1')?.request.id, 'att_1');

    // Append enough items to trigger pruneInterval & index error/session.info text
    for (let i = 3; i <= 55; i += 1) {
      legacyStore.append({
        seq: i,
        at: i,
        stream: 'agent',
        sessionId: 'ses_leg',
        adapterId: 'a1',
        parentSessionId: null,
        turnId: 't1',
        event:
          i % 2 === 0 ? { type: 'error', message: `err_${i}` } : { type: 'session.info', title: `ttl_${i}` },
      });
    }

    // Empty error/session.info messages hit extractIndexText null branches (store.ts:157, 162)
    legacyStore.append({
      seq: 56,
      at: 56,
      stream: 'agent',
      sessionId: 'ses_leg',
      adapterId: 'a1',
      parentSessionId: null,
      turnId: 't1',
      event: { type: 'error', message: '' },
    });
    legacyStore.append({
      seq: 57,
      at: 57,
      stream: 'agent',
      sessionId: 'ses_leg',
      adapterId: 'a1',
      parentSessionId: null,
      turnId: 't1',
      event: { type: 'session.info', title: '' },
    });

    // Coalesced touchSession microtask flush + a second touchSession flushed by close()
    const ses = legacyStore.getSession('ses_leg')!;
    ses.title = 'Updated Title';
    legacyStore.touchSession(ses);
    await new Promise((r) => setTimeout(r, 0));

    // Search with query -> hits FTS & OR fallback
    assert.ok(legacyStore.search({ q: 'Updated' }).length >= 1);
    assert.equal(legacyStore.search({ q: 'nonexistenttermxyz' }).length, 0);
    assert.equal(legacyStore.search({ q: 'Updated missingsecondterm' }).length >= 1, true);

    ses.title = 'Closed Title';
    legacyStore.touchSession(ses);
    // Deleting session clears its pending requests too
    legacyStore.deleteSession('ses_leg');
    assert.equal(legacyStore.getRequest('att_1'), undefined);
    await legacyStore.close();

    // 2. Stale lock recovery & active lock error
    const lockDir = join(dir, 'locks');
    await mkdir(lockDir, { recursive: true });
    await writeFile(join(lockDir, 'dirijen.lock'), '{bad-json');
    const sLock1 = createStore(ctx, { dir: lockDir });
    await sLock1.load();
    await assert.rejects(() => createStore(ctx, { dir: lockDir }).load(), /in use by process/);
    // Also test live foreign-pid lock rejection (store.ts:270-272)
    await writeFile(join(lockDir, 'dirijen.lock'), JSON.stringify({ pid: process.pid + 999 }));
    const liveForeignCtx = {
      ...ctx,
      process: {
        ...ctx.process,
        isAlive: () => true,
      },
    };
    await assert.rejects(() => createStore(liveForeignCtx, { dir: lockDir }).load(), /in use by process/);
    const contendingStaleCtx = {
      ...ctx,
      fs: {
        ...ctx.fs,
        createExclusive: async () => false,
        read: async () => JSON.stringify({ pid: process.pid + 888 }),
        remove: async () => undefined,
      },
      process: {
        ...ctx.process,
        isAlive: () => false,
      },
    };
    await assert.rejects(() => createStore(contendingStaleCtx, { dir: lockDir }).load(), /in use by process/);
    await writeFile(join(lockDir, 'dirijen.lock'), JSON.stringify({ pid: process.pid }));
    await sLock1.close();

    // 3. Corrupt SQLite rows + empty search chunks backfill + FTS fallback + metadata fallback
    const fakeDriverDir = join(dir, 'nofs');
    const sReal = createStore(ctx, { dir: fakeDriverDir });
    await sReal.load();
    sReal.putSession({
      id: 's_bf',
      adapterId: 'a1',
      parentSessionId: null,
      cwd: '/bf',
      title: 'Backfill Keyword Here',
      state: 'idle',
      createdAt: 1,
      updatedAt: 1,
      nativeId: null,
      pendingAttention: [],
      commands: [],
      forkFrom: null,
      generation: 1,
      availableModes: [],
      availableEfforts: [],
      lastSeq: 0,
      preAuthorized: false,
      onNoAnswer: 'deny',
      preAuthorize: null,
    });
    sReal.putSession({
      id: 's_bf2',
      adapterId: 'a1',
      parentSessionId: null,
      cwd: '/bf2',
      title: 'Backfill Second Session',
      state: 'idle',
      createdAt: 2,
      updatedAt: 2,
      nativeId: null,
      pendingAttention: [],
      commands: [],
      forkFrom: null,
      generation: 1,
      availableModes: [],
      availableEfforts: [],
      lastSeq: 0,
      preAuthorized: false,
      onNoAnswer: 'deny',
      preAuthorize: null,
    });
    sReal.append({
      seq: 1,
      at: 1,
      stream: 'runtime',
      sessionId: 's_bf',
      event: {
        type: 'prompt.submitted',
        sessionId: 's_bf',
        turnId: 't1',
        text: `Backfill chunk body ${'word '.repeat(60)}`,
      },
    });
    sReal.append({
      seq: 2,
      at: 2,
      stream: 'agent',
      sessionId: 's_bf',
      adapterId: 'a1',
      parentSessionId: null,
      turnId: 't1',
      event: { type: 'error', message: 'Second Backfill chunk for snippet accumulation' },
    });
    await sReal.close();

    // Inject corrupt rows & clear chunks for backfill test
    const db = createDefaultSqlDriver().open(join(fakeDriverDir, 'dirijen.db'));
    db.exec(`DELETE FROM core_search_words; DELETE FROM core_search_refs;`);
    db.prepare('INSERT INTO core_sessions VALUES (?, ?, ?)').run('bad1', '{corrupt', 1);
    db.prepare('INSERT INTO core_sessions VALUES (?, ?, ?)').run('bad2', JSON.stringify({ wrong: true }), 1);
    db.prepare('INSERT INTO core_attention VALUES (?, ?, ?)').run('a_b1', 's1', '{corrupt');
    db.prepare('INSERT INTO core_attention VALUES (?, ?, ?)').run(
      'a_b2',
      's1',
      JSON.stringify({ wrong: true }),
    );
    db.prepare('INSERT INTO core_events VALUES (?, ?, ?, ?, ?)').run(99, 's1', 'agent', 'err', '{corrupt');
    db.prepare('INSERT INTO core_events VALUES (?, ?, ?, ?, ?)').run(
      100,
      's1',
      'agent',
      'err',
      JSON.stringify({ bad: true }),
    );
    db.close();

    // Proxy sqlDriver that throws on FTS5 MATCH so store.ts exercises chunkListStmt fallback
    const baseDriver = createDefaultSqlDriver();
    const failingMatchDriver = {
      open(path: string, openOpts?: { readonly?: boolean }) {
        const inner = baseDriver.open(path, openOpts);
        return {
          exec: (sql: string) => inner.exec(sql),
          close: () => inner.close(),
          prepare(sql: string) {
            const stmt = inner.prepare(sql);
            if (sql.includes('MATCH')) {
              return {
                run: (...args: unknown[]) => stmt.run(...args),
                get: (...args: unknown[]) => stmt.get(...args),
                all: () => {
                  throw new Error('simulated FTS MATCH failure');
                },
              };
            }
            return stmt;
          },
        };
      },
    };
    const sReopen = createStore(ctx, { dir: fakeDriverDir, sqlDriver: failingMatchDriver });
    await sReopen.load();
    assert.equal((await sReopen.readLog()).length, 2);
    const fallbackRes = sReopen.search({ q: 'Backfill' });
    assert.equal(fallbackRes.length, 2);
    assert.ok(fallbackRes[0]!.snippets.length >= 2);
    await sReopen.close();

    // Metadata-only fallback (readOnly DB with only core_sessions/core_attention/core_events)
    const metaDir = join(dir, 'metaonly');
    await mkdir(metaDir, { recursive: true });
    const metaDb = createDefaultSqlDriver().open(join(metaDir, 'dirijen.db'));
    metaDb.exec(`
      CREATE TABLE core_sessions (id TEXT PRIMARY KEY, data_json TEXT NOT NULL, updated_at INTEGER NOT NULL);
      CREATE TABLE core_attention (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, data_json TEXT NOT NULL);
      CREATE TABLE core_events (seq INTEGER PRIMARY KEY, session_id TEXT, stream TEXT NOT NULL, event_type TEXT NOT NULL, data_json TEXT NOT NULL);
    `);
    metaDb.prepare('INSERT INTO core_sessions VALUES (?, ?, ?)').run(
      's_m',
      JSON.stringify({
        id: 's_m',
        adapterId: 'a1',
        cwd: '/meta/cwd',
        title: 'Metadata Hit',
        state: 'idle',
        createdAt: 1,
        updatedAt: 1,
        nativeId: null,
        pendingAttention: [],
        commands: [],
        forkFrom: null,
        generation: 1,
      }),
      1,
    );
    metaDb.prepare('INSERT INTO core_sessions VALUES (?, ?, ?)').run(
      's_m2',
      JSON.stringify({
        id: 's_m2',
        adapterId: 'a1',
        cwd: '/meta/cwd2',
        title: 'Metadata Hit Two',
        state: 'idle',
        createdAt: 2,
        updatedAt: 2,
        nativeId: null,
        pendingAttention: [],
        commands: [],
        forkFrom: null,
        generation: 1,
      }),
      2,
    );
    metaDb.close();
    const sMeta = createStore(ctx, { dir: metaDir, readOnly: true });
    await sMeta.load();
    assert.equal(sMeta.search({ q: 'Metadata' }).length, 2);
    await sMeta.close();

    // 4. Flush error catch (store.ts:225-226, 240, 749), backfill inner & outer catch (store.ts:725-730), and migrateLegacyState rollback
    const errDir = join(dir, 'flush-err');
    let failUpsert = false;
    let failChunkInsert = false;
    let failCountQuery = false;
    const flakyDriver = {
      open(path: string, openOpts?: { readonly?: boolean }) {
        const inner = baseDriver.open(path, openOpts);
        return {
          exec: (sql: string) => inner.exec(sql),
          close: () => inner.close(),
          prepare(sql: string) {
            if (failCountQuery && sql.includes('COUNT(*) AS n FROM core_search_refs')) {
              throw new Error('outer backfill query fail');
            }
            const stmt = inner.prepare(sql);
            return {
              get: (...a: unknown[]) => stmt.get(...a),
              all: (...a: unknown[]) => stmt.all(...a),
              run: (...a: unknown[]) => {
                if (failUpsert && sql.includes('INTO core_sessions')) throw new Error('upsert fail');
                if (failChunkInsert && sql.includes('INTO core_search_refs')) throw new Error('chunk fail');
                return stmt.run(...a);
              },
            };
          },
        };
      },
    };
    const sFlaky = createStore(ctx, { dir: errDir, sqlDriver: flakyDriver });
    await sFlaky.load();
    const sItem = {
      id: 's_flaky',
      adapterId: 'a1',
      parentSessionId: null,
      cwd: '/w',
      title: 'Flaky',
      state: 'idle' as const,
      createdAt: 1,
      updatedAt: 1,
      nativeId: null,
      pendingAttention: [],
      commands: [],
      forkFrom: null,
      generation: 1,
      availableModes: [],
      availableEfforts: [],
      lastSeq: 0,
      preAuthorized: false,
      onNoAnswer: 'deny' as const,
      preAuthorize: null,
    };
    sFlaky.putSession(sItem);
    failUpsert = true;
    sFlaky.touchSession({ ...sItem, title: 'T2' });
    await new Promise((r) => setTimeout(r, 0)); // The scheduled write fails and schedules a bounded retry.
    sFlaky.touchSession({ ...sItem, title: 'T3' });
    await assert.rejects(() => sFlaky.flush(), /upsert fail/);
    failUpsert = false;
    await sFlaky.flush();
    await sFlaky.close();
    const persisted = createDefaultSqlDriver().open(join(errDir, 'dirijen.db'));
    try {
      const row = persisted.prepare('SELECT data_json FROM core_sessions WHERE id = ?').get('s_flaky') as
        | { data_json?: string }
        | undefined;
      assert.equal(JSON.parse(row?.data_json ?? '{}').title, 'T3');
    } finally {
      persisted.close();
    }

    // Reopen with empty chunks + failChunkInsert -> inner backfill catch + clean line 729 exit
    const flakyDb = createDefaultSqlDriver().open(join(errDir, 'dirijen.db'));
    flakyDb.exec('DELETE FROM core_search_words; DELETE FROM core_search_refs;');
    flakyDb.close();
    failUpsert = false;
    failChunkInsert = true;
    const sInnerBackfillFail = createStore(ctx, { dir: errDir, sqlDriver: flakyDriver });
    await sInnerBackfillFail.load();
    await sInnerBackfillFail.close();

    // Now trigger outer backfill query fail (store.ts:730)
    failChunkInsert = false;
    failCountQuery = true;
    const sOuterBackfillFail = createStore(ctx, { dir: errDir, sqlDriver: flakyDriver });
    await sOuterBackfillFail.load();
    await sOuterBackfillFail.close();

    // migrateLegacyState rollback on throwing upsertSessionStmt
    const migDir = join(dir, 'mig-rollback');
    await mkdir(migDir, { recursive: true });
    await writeFile(join(migDir, 'sessions.json'), JSON.stringify([sItem]));
    const migDb = createDefaultSqlDriver().open(join(migDir, 'mig.db'));
    migDb.exec(`
      CREATE TABLE core_sessions (id TEXT PRIMARY KEY, data_json TEXT NOT NULL, updated_at INTEGER NOT NULL);
      CREATE TABLE core_attention (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, data_json TEXT NOT NULL);
      CREATE TABLE core_events (seq INTEGER PRIMARY KEY, session_id TEXT, stream TEXT NOT NULL, event_type TEXT NOT NULL, data_json TEXT NOT NULL);
    `);
    const wrappedMigDb = baseDriver.open(join(migDir, 'mig.db'));
    migDb.close();
    await assert.rejects(
      () =>
        migrateLegacyState({
          ctx,
          db: wrappedMigDb,
          dir: migDir,
          retain: 10,
          upsertSessionStmt: {
            run: () => {
              throw new Error('mig insert boom');
            },
            get: () => undefined,
            all: () => [],
          },
          upsertAttentionStmt: wrappedMigDb.prepare('INSERT INTO core_attention VALUES (?, ?, ?)'),
          insertEventStmt: wrappedMigDb.prepare('INSERT INTO core_events VALUES (?, ?, ?, ?, ?)'),
        }),
      /mig insert boom/,
    );
    wrappedMigDb.close();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
