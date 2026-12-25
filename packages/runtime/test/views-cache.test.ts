/**
 * Regression tests for instance-owned compiled-view caches: no module-global
 * sharing, full-content cache keys, bounded LRU behavior, and per-runtime
 * invalidation isolation.
 */
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { Message, Session } from '@dirijen/protocol';
import { type AgentAdapter, defineAdapter } from '@dirijen/protocol/adapter';
import { createRecallRuntime } from '../src/recall-runtime.ts';
import { createDirijen } from '../src/runtime.ts';
import {
  compileTranscript,
  createTranscriptCompiler,
  invalidateCompiledViews,
} from '../src/views/compiler.ts';

function messagesWithMiddle(middle: string): Message[] {
  return [
    {
      id: 'm1',
      sessionId: 'ses_same',
      seq: 1,
      at: 1000,
      role: 'user',
      blocks: [{ type: 'text', text: 'same opening question' }],
    },
    {
      id: 'm2',
      sessionId: 'ses_same',
      seq: 2,
      at: 2000,
      role: 'assistant',
      blocks: [{ type: 'text', text: middle }],
    },
    {
      id: 'm3',
      sessionId: 'ses_same',
      seq: 3,
      at: 3000,
      role: 'user',
      blocks: [{ type: 'text', text: 'same follow up' }],
    },
    {
      id: 'm4',
      sessionId: 'ses_same',
      seq: 4,
      at: 4000,
      role: 'assistant',
      blocks: [{ type: 'text', text: 'same closing answer' }],
    },
  ];
}

const compileInput = (middle: string, sessionId = 'ses_same') => ({
  sessionId,
  messages: messagesWithMiddle(middle),
  projectionHeadSeq: 4,
  source: 'dirijen-log' as const,
  redact: false,
});

const sessionOf = (id: string): Session => ({
  id,
  adapterId: 'adapter-a',
  parentSessionId: null,
  cwd: '/workspace',
  state: 'idle',
  nativeId: null,
  forkFrom: null,
  commands: [],
  availableModes: [],
  availableEfforts: [],
  createdAt: 0,
  updatedAt: 0,
  lastSeq: 4,
  pendingAttention: [],
  generation: 0,
  preAuthorized: true,
  onNoAnswer: 'deny',
  preAuthorize: null,
});

const cacheAdapter = (firstReply: string): AgentAdapter =>
  defineAdapter({
    id: 'cache-adapter',
    name: 'Synthetic Cache Harness',
    tier: 'T0',
    probe: async () => ({
      installed: true,
      binary: 'synthetic',
      version: '1',
      auth: { state: 'unknown' },
    }),
    capabilities: { streaming: true, resume: true },
    attention: {
      structured: false,
      kinds: [],
      outcomes: [],
      persistence: 'none',
      policyBinding: false,
      policyIntercept: false,
    },
    onNoAnswer: 'deny',
    auth: { allowed: ['none'], orchestratorConsumerOAuth: 'allowed', requiresUnmodifiedBinary: false },
    async *run(runOpts) {
      yield { type: 'session.started', sessionId: `native_${runOpts.sessionId}` };
      const text = runOpts.prompt === 'seed' ? firstReply : 'same final answer';
      yield { type: 'text.delta', text };
      yield { type: 'turn.completed', stopReason: 'end_turn' };
    },
  });

test('view compiler cache — instance-owned, full-content keyed, and invalidated per session', () => {
  const first = createTranscriptCompiler();
  const second = createTranscriptCompiler();
  const alpha = compileInput('alpha middle answer');
  const beta = compileInput('beta middle answer');

  const alphaFirst = first.compile(alpha);
  const alphaAgain = first.compile({
    ...alpha,
    messages: alpha.messages.map((message) => ({ ...message })),
  });
  assert.equal(alphaFirst, alphaAgain, 'repeat compile hits the owning instance cache');

  const betaFirst = first.compile(beta);
  assert.notEqual(alphaFirst, betaFirst);
  assert.ok(alphaFirst.lines.join('\n').includes('alpha middle answer'));
  assert.ok(!alphaFirst.lines.join('\n').includes('beta middle answer'));
  assert.ok(betaFirst.lines.join('\n').includes('beta middle answer'));
  assert.ok(!betaFirst.lines.join('\n').includes('alpha middle answer'));

  const secondAlpha = second.compile(alpha);
  assert.notEqual(secondAlpha, alphaFirst, 'compiler instances do not share cached objects');
  assert.ok(secondAlpha.lines.join('\n').includes('alpha middle answer'));
  assert.equal(first.size, 2);
  assert.equal(second.size, 1);

  first.invalidate('ses_other');
  assert.equal(first.size, 2, 'unrelated session invalidation leaves entries intact');
  first.invalidate('ses_same');
  assert.equal(first.size, 0);
  assert.equal(second.size, 1, 'invalidating one compiler leaves other instances warm');
  assert.equal(second.compile(alpha), secondAlpha);

  const alphaAfterInvalidation = first.compile(alpha);
  assert.notEqual(alphaAfterInvalidation, alphaFirst);
  assert.equal(alphaAfterInvalidation.lines.join('\n'), alphaFirst.lines.join('\n'));

  const standaloneA = compileTranscript(alpha);
  const standaloneB = compileTranscript(alpha);
  assert.notEqual(standaloneA, standaloneB, 'standalone helper keeps no module-global cache');
  invalidateCompiledViews();
  assert.notEqual(compileTranscript(alpha), standaloneA);
});

test('view compiler cache — bounded LRU touches hits and evicts least recently used', () => {
  const compiler = createTranscriptCompiler({ maxEntries: 2 });
  const compile = (sessionId: string) => compiler.compile(compileInput('body', sessionId));

  const a = compile('a');
  const b = compile('b');
  assert.equal(compiler.size, 2);
  assert.equal(compile('a'), a, 'cache hit refreshes recency');
  const c = compile('c');
  assert.equal(compiler.size, 2, 'cache stays bounded by maxEntries');
  assert.equal(compile('a'), a, 'recently touched entry survives eviction');
  assert.notEqual(compile('b'), b, 'least recent entry was evicted');
  assert.notEqual(compile('c'), c, 'subsequent overflow evicts the next oldest');

  const defaults = createTranscriptCompiler();
  const first = defaults.compile(compileInput('body', 's0'));
  let last = first;
  for (let index = 1; index <= 32; index += 1) {
    last = defaults.compile(compileInput('body', `s${index}`));
  }
  assert.equal(defaults.size, 32, 'default cache remains bounded');
  assert.equal(defaults.compile(compileInput('body', 's32')), last);
  assert.notEqual(defaults.compile(compileInput('body', 's0')), first);
});

test('recall runtime — default compiler caches are isolated and injected compilers are used', async () => {
  const session = sessionOf('ses_same');
  const makeRecall = (middle: string, compiler?: ReturnType<typeof createTranscriptCompiler>) =>
    createRecallRuntime({
      listSessions: () => [session],
      getSession: () => session,
      searchStore: () => [],
      projectedMessages: () => messagesWithMiddle(middle),
      headSeq: () => 4,
      loadNative: async () => undefined,
      now: () => 0,
      ...(compiler !== undefined ? { compiler } : {}),
    });

  const alpha = await makeRecall('alpha recall body').viewFor(session, { view: 'full' });
  const beta = await makeRecall('beta recall body').viewFor(session, { view: 'full' });
  assert.ok(alpha.markdown.includes('alpha recall body'));
  assert.ok(!alpha.markdown.includes('beta recall body'));
  assert.ok(beta.markdown.includes('beta recall body'));
  assert.ok(!beta.markdown.includes('alpha recall body'));

  const injected = createTranscriptCompiler();
  const recall = makeRecall('injected body', injected);
  await recall.viewFor(session, { view: 'full' });
  assert.equal(injected.size, 1);
  await recall.viewFor(session, { view: 'full' });
  assert.equal(injected.size, 1);
});

test('runtime instances — same session identity and head never leak stale compiled views', async () => {
  const rootA = await mkdtemp(join(tmpdir(), 'dirijen-view-cache-a-'));
  const rootB = await mkdtemp(join(tmpdir(), 'dirijen-view-cache-b-'));
  const runtimeA = await createDirijen({
    adapters: [cacheAdapter('first runtime middle only')],
    stateDir: join(rootA, 'state'),
  });
  const runtimeB = await createDirijen({
    adapters: [cacheAdapter('second runtime middle only')],
    stateDir: join(rootB, 'state'),
  });
  try {
    const sessionA = await runtimeA.sessions.create({
      adapterId: 'cache-adapter',
      cwd: rootA,
      title: 'Same title',
      onNoAnswer: 'deny',
    });
    const sessionB = await runtimeB.sessions.create({
      adapterId: 'cache-adapter',
      cwd: rootB,
      title: 'Same title',
      onNoAnswer: 'deny',
    });
    assert.equal(sessionA.id, 'ses_1');
    assert.equal(sessionB.id, 'ses_1');

    await runtimeA.sessions.prompt(sessionA.id, 'seed');
    await runtimeA.sessions.prompt(sessionA.id, 'tail');
    await runtimeB.sessions.prompt(sessionB.id, 'seed');
    await runtimeB.sessions.prompt(sessionB.id, 'tail');
    const snapshotA = await runtimeA.sessions.snapshot(sessionA.id);
    const snapshotB = await runtimeB.sessions.snapshot(sessionB.id);
    assert.equal(snapshotA.headSeq, snapshotB.headSeq);

    const viewA = await runtimeA.sessions.view(sessionA.id, { view: 'full' });
    const viewB = await runtimeB.sessions.view(sessionB.id, { view: 'full' });
    assert.ok(viewA.markdown.includes('first runtime middle only'));
    assert.ok(!viewA.markdown.includes('second runtime middle only'));
    assert.ok(viewB.markdown.includes('second runtime middle only'));
    assert.ok(!viewB.markdown.includes('first runtime middle only'));

    // A mutation and delete in one runtime only invalidates that runtime's cache.
    await runtimeB.sessions.prompt(sessionB.id, 'tail');
    const viewBMutated = await runtimeB.sessions.view(sessionB.id, { view: 'full' });
    assert.ok(viewBMutated.markdown.includes('second runtime middle only'));
    assert.notEqual(viewBMutated.projectionHeadSeq, viewB.projectionHeadSeq);
    assert.deepEqual(await runtimeA.sessions.view(sessionA.id, { view: 'full' }), viewA);
    await runtimeA.sessions.delete(sessionA.id);
    const viewBAfterDelete = await runtimeB.sessions.view(sessionB.id, { view: 'full' });
    assert.ok(viewBAfterDelete.markdown.includes('second runtime middle only'));
  } finally {
    await runtimeA.close();
    await runtimeB.close();
    await rm(rootA, { recursive: true, force: true });
    await rm(rootB, { recursive: true, force: true });
  }
});
