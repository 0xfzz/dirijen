/**
 * Phase 4 runtime contracts: centralized defaults, shared event journal and
 * effort mapping, media failure reporting, digest/compaction/instruction
 * helpers, and explicit transcript-source loading.
 */
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createCtx } from '@dirijen/platform';
import type { AgentAdapter, AgentEvent, AgentSession, Message, Session, StreamItem } from '@dirijen/protocol';
import { defineAdapter } from '@dirijen/protocol/adapter';
import { createBus } from '../src/bus.ts';
import { isCompactSummaryText } from '../src/compaction.ts';
import { RUNTIME_DEFAULTS } from '../src/defaults.ts';
import { ingestToolEvent, MediaStoreError } from '../src/media.ts';
import { prepareRecallContext } from '../src/recall/context.ts';
import { digestFromView } from '../src/recall/digest.ts';
import { buildDigest } from '../src/recall.ts';
import { createRecallRuntime } from '../src/recall-runtime.ts';
import { resolveTranscriptSourceDecision } from '../src/recall-runtime-state.ts';
import { createRedactor, REDACTED } from '../src/redact.ts';
import { createDirijen } from '../src/runtime.ts';
import {
  applyThoughtConfigSelection,
  isEffortUsable,
  mirrorEffortToThoughtConfig,
  projectThoughtConfig,
} from '../src/sessions/session/effort-projection.ts';
import { composeOutboundPrompt, validateOutboundText } from '../src/sessions/session/prompt-utils.ts';
import { createEventReducer } from '../src/sessions/session/reducer.ts';
import { createStore } from '../src/store.ts';
import { createTranscriptCompiler } from '../src/views/compiler.ts';

const tmp = (prefix: string) => mkdtemp(join(tmpdir(), prefix));

function makeSession(overrides: Partial<Session> & { id: string }): Session {
  return {
    adapterId: 'adapter-a',
    parentSessionId: null,
    cwd: '/workspace',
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
  };
}

function message(seq: number, text: string): Message {
  return {
    id: `msg_${seq}`,
    sessionId: 'ses_1',
    seq,
    at: seq,
    role: 'user',
    blocks: [{ type: 'text', text }],
  };
}

const baseAdapter = (overrides: Partial<AgentAdapter> = {}): AgentAdapter =>
  defineAdapter({
    id: 'phase4-adapter',
    name: 'Phase4',
    tier: 'T1',
    probe: async () => ({ installed: true, binary: 'x', version: '1', auth: { state: 'unknown' } }),
    capabilities: { streaming: true, resume: false, compact: true },
    attention: {
      structured: false,
      kinds: ['permission'],
      outcomes: [],
      persistence: 'none',
      policyBinding: false,
      policyIntercept: false,
    },
    onNoAnswer: 'deny',
    auth: { allowed: ['none'], orchestratorConsumerOAuth: 'allowed', requiresUnmodifiedBinary: false },
    async *run() {
      yield { type: 'turn.completed', stopReason: 'end_turn' };
    },
    ...overrides,
  });

test('defaults — central object keeps documented limits and constructors honor overrides', async () => {
  assert.equal(RUNTIME_DEFAULTS.bus.subscriberLimit, 2_000);
  assert.equal(RUNTIME_DEFAULTS.handles.openTimeoutMs, 60_000);
  assert.equal(RUNTIME_DEFAULTS.turns.iteratorCleanupMs, 250);
  assert.equal(RUNTIME_DEFAULTS.recall.minTimeoutMs, 10);
  assert.equal(RUNTIME_DEFAULTS.recall.implicitTimeoutFloorMs, 10_000);
  assert.equal(RUNTIME_DEFAULTS.store.searchChunkChars, 8_000);
  assert.equal(RUNTIME_DEFAULTS.store.deltaMaxChars, 4_000);
  assert.equal(RUNTIME_DEFAULTS.views.compiledCacheEntries, 32);
  assert.equal(RUNTIME_DEFAULTS.recall.nativeHistoryMaxPages, 20);
  assert.equal(RUNTIME_DEFAULTS.recall.nativeHistoryPageLimit, 200);

  const bus = createBus({ historyLimit: 2, now: () => 1 });
  for (let i = 1; i <= 4; i += 1) {
    bus.publishRuntime({ type: 'session.closed', sessionId: `s${i}` }, `s${i}`);
  }
  assert.equal(bus.items().length, 2, 'historyLimit override bounds retained items');

  const compiler = createTranscriptCompiler({ maxEntries: 1 });
  compiler.compile({
    sessionId: 's1',
    messages: [message(1, 'one')],
    projectionHeadSeq: 1,
    source: 'dirijen-log',
  });
  compiler.compile({
    sessionId: 's2',
    messages: [message(2, 'two')],
    projectionHeadSeq: 1,
    source: 'dirijen-log',
  });
  assert.equal(compiler.size, 1, 'maxEntries override bounds the compiled-view cache');

  const dir = await tmp('dirijen-phase4-defaults-');
  const ctx = createCtx({ quiet: true });
  const store = createStore(ctx, { dir, retain: 1 });
  await store.load();
  try {
    for (let seq = 1; seq <= 3; seq += 1) {
      store.append({
        stream: 'runtime',
        seq,
        at: seq,
        sessionId: null,
        event: { type: 'session.closed', sessionId: `s${seq}` },
      });
    }
    assert.equal((await store.readLog()).length, 1, 'retain override bounds the durable log');
  } finally {
    await store.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('effort mapping — reducer config projection and setters share one mapping', () => {
  const options = [
    {
      id: 'thinking',
      name: 'Thinking',
      category: 'thought' as const,
      type: 'select' as const,
      current: 'low',
      choices: [
        { value: 'low', name: 'Low' },
        { value: 'high', name: 'High' },
      ],
    },
  ];
  const reduced = makeSession({ id: 's_reduced' });
  const reduce = createEventReducer({
    bus: createBus({ now: () => 0 }),
    lifecycle: {
      require: () => {
        throw new Error('unused');
      },
      touch: () => undefined,
      setState: () => undefined,
      settleState: () => undefined,
      recoverState: () => undefined,
    },
    models: {
      list: async () => [],
      assertKnown: async () => undefined,
      learn: () => undefined,
      invalidate: () => undefined,
    },
  });
  reduce(reduced, { type: 'config', options });

  const projected = makeSession({ id: 's_projected' });
  projectThoughtConfig(projected, options);
  assert.deepEqual(reduced.availableEfforts, projected.availableEfforts);
  assert.equal(reduced.activeEffort, projected.activeEffort);

  mirrorEffortToThoughtConfig(reduced, 'high');
  assert.equal(reduced.configOptions?.find((option) => option.id === 'thinking')?.current, 'high');

  const generic = makeSession({
    id: 's_generic',
    configOptions: options.map((option) => ({ ...option, choices: option.choices.map((c) => ({ ...c })) })),
  });
  applyThoughtConfigSelection(generic, 'high', 'thinking');
  assert.equal(generic.effort, 'high');
  assert.equal(generic.activeEffort, 'high');
  assert.equal(generic.configOptions?.find((option) => option.id === 'thinking')?.current, 'high');
  const projectedLevels = projected.availableEfforts ?? [];
  assert.equal(isEffortUsable(generic.effort, projectedLevels), true);
  assert.equal(isEffortUsable('extreme', projectedLevels), false);
  assert.equal(isEffortUsable(undefined, projectedLevels), false);
});

test('event journal — error and operation paths stamp lastSeq and persist replay state', async () => {
  const root = await tmp('dirijen-phase4-journal-');
  const stateDir = join(root, 'state');
  let handleCalls = 0;
  const adapter = baseAdapter({
    capabilities: {
      streaming: true,
      resume: true,
      mcp: false,
      images: false,
      compact: true,
    },
    async *run() {
      yield { type: 'session.started', sessionId: 'native-journal' };
      yield { type: 'text.delta', text: 'partial answer' };
      throw new Error('synthetic failure');
    },
    openSession: async (): Promise<AgentSession> => {
      handleCalls += 1;
      return {
        nativeId: 'native-journal',
        async *send() {
          yield { type: 'session.started', sessionId: 'native-journal' };
          yield { type: 'text.delta', text: 'partial answer' };
          throw new Error('synthetic failure');
        },
        compact() {
          return (async function* () {
            yield { type: 'compaction', status: 'started', tokensBefore: 100 };
            yield { type: 'compaction', status: 'completed', tokensAfter: 40 };
          })();
        },
        async close() {},
      };
    },
  });
  const d = await createDirijen({ stateDir, adapters: [adapter] });
  let sessionId = '';
  try {
    const session = await d.sessions.create({ adapterId: adapter.id, cwd: '/workspace', onNoAnswer: 'deny' });
    sessionId = session.id;
    const turn = await d.sessions.prompt(session.id, 'trigger failure');
    assert.equal(turn.stopReason, 'error');
    assert.equal((await d.sessions.get(session.id)).error, 'synthetic failure');

    const history = await d.events.history({ sessionId: session.id });
    const agentSeq = (items: readonly StreamItem[]) =>
      items.filter((item) => item.stream === 'agent').at(-1)?.seq ?? 0;
    const errorSeq = agentSeq(
      history.filter((item) => item.stream === 'agent' && item.event.type === 'error'),
    );
    assert.ok(errorSeq > 0);
    assert.equal((await d.sessions.get(session.id)).lastSeq, errorSeq, 'error path updates lastSeq');

    const beforeOperation = (await d.sessions.get(session.id)).lastSeq;
    await d.sessions.compact(session.id);
    const afterHistory = await d.events.history({ sessionId: session.id });
    const operationSeq = agentSeq(afterHistory.filter((item) => item.stream === 'agent'));
    assert.ok(operationSeq > beforeOperation);
    assert.equal(
      (await d.sessions.get(session.id)).lastSeq,
      operationSeq,
      'turn.operation path updates lastSeq',
    );
    assert.ok(handleCalls >= 1);
  } finally {
    await d.close();
  }

  // Reopen the durable log through a read-only observer: projection still
  // carries the error turn and the persisted lastSeq is consistent.
  const observer = await createDirijen({ stateDir, readOnly: true });
  try {
    const reopened = await observer.sessions.get(sessionId);
    const log = await observer.events.history({ sessionId });
    const lastAgent = log.filter((item) => item.stream === 'agent').at(-1);
    assert.equal(reopened.lastSeq, lastAgent?.seq);
    const messages = await observer.sessions.messages(sessionId);
    assert.ok(
      messages.some((item) =>
        item.blocks.some((block) => block.type === 'error' && block.message === 'synthetic failure'),
      ),
    );
  } finally {
    await observer.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('media ingestion — media store failure reports one typed error and yields omitted text', async () => {
  const errors: MediaStoreError[] = [];
  const store = {
    dir: '/tmp/media',
    async put() {
      throw new Error('disk full');
    },
    async read() {
      return undefined;
    },
    async has() {
      return false;
    },
    async delete() {},
    async gc() {
      return 0;
    },
  };
  const event: AgentEvent = {
    type: 'tool.result',
    id: 'call-1',
    status: 'ok',
    activity: {
      operation: 'read',
      content: [
        {
          type: 'media',
          media: {
            mediaType: 'image/png',
            name: 'shot.png',
            data: 'data:image/png;base64,iVBORw0KGgo=',
          },
        },
      ],
    },
  };
  const ingested = await ingestToolEvent(event, store, (error) => errors.push(error));
  assert.equal(errors.length, 1);
  assert.ok(errors[0] instanceof MediaStoreError);
  assert.equal(errors[0]?.code, 'MEDIA_STORE_FAILED');
  assert.equal(errors[0]?.mediaType, 'image/png');
  if (ingested.type !== 'tool.result') throw new Error('unexpected event variant');
  assert.deepEqual(ingested.activity?.content, [
    { type: 'text', text: "[image 'shot.png' could not be stored]" },
  ]);
});

test('digest, compaction marker, instruction prep, and outbound text helpers stay consistent', () => {
  const session = makeSession({ id: 's1', title: 'Digest', updatedAt: 0 });
  const long = [message(1, 'x'.repeat(500)), message(2, 'y'.repeat(500))];
  const built = buildDigest(session, long, { maxChars: 200 });
  const view = {
    sessionId: 's1',
    view: 'full' as const,
    source: 'dirijen-log' as const,
    projectionHeadSeq: 1,
    markdown: 'z'.repeat(500),
    lines: ['z'.repeat(500)],
    pointers: [],
    totalLines: 1,
    tokens: 10,
    truncated: false,
    redactionCount: 0,
  };
  const fromView = digestFromView(session, view, { maxChars: 200 });
  assert.equal(built.truncated, true);
  assert.equal(fromView.truncated, true);
  assert.ok(built.markdown.endsWith('\n…[truncated]'));
  assert.ok(fromView.markdown.endsWith('\n…[truncated]'));
  assert.equal(built.chars, built.markdown.length);
  assert.equal(fromView.chars, fromView.markdown.length);

  assert.equal(isCompactSummaryText('  [compact summary — 12 lines]'), true);
  assert.equal(isCompactSummaryText('[compaction: completed]'), false);

  const sent = new Set<string>();
  const redactor = createRedactor([
    { id: 'host', pattern: /hosttok_[A-Za-z0-9]{8,}/g, replace: () => REDACTED },
  ]);
  const first = prepareRecallContext({
    sessionId: 's1',
    scope: 'cwd',
    body: 'body hosttok_ABCDEFGH1234',
    sent,
    redactor,
  });
  const second = prepareRecallContext({
    sessionId: 's1',
    scope: 'cwd',
    body: 'second body',
    sent,
    redactor,
  });
  assert.equal(first.instructionsInjected, true);
  assert.ok(!first.context.includes('dirijen_recall_instructions'));
  assert.ok(!first.context.includes('hosttok_ABCDEFGH1234'));
  assert.equal(second.instructionsInjected, false);
  assert.ok(!second.context.includes('dirijen_recall_instructions'));

  assert.throws(
    () => validateOutboundText('   ', 'prompt'),
    (error: unknown) => (error as { message?: string }).message === 'prompt is empty',
  );
  assert.throws(
    () => validateOutboundText('a\0b', 'steer'),
    (error: unknown) => (error as { message?: string }).message === 'steer text contains a NUL byte',
  );
  const composed = composeOutboundPrompt('hello', ['  ', 'ctx', undefined]);
  assert.deepEqual(composed, { context: 'ctx', text: 'ctx\n\nhello' });
});

test('transcript loader — explicit source decision table, one native attempt per resolve, and cache reuse', async () => {
  const projected: Message[] = [message(1, 'projected line')];
  const native: Message[] = [message(2, 'native line')];
  const baseSession = makeSession({
    id: 's1',
    adapterId: 'a1',
    nativeId: 'native-1',
  });

  // Explicit dirijen-log never invokes the native loader even when projection is empty.
  let logCalls = 0;
  const logRuntime = createRecallRuntime({
    listSessions: () => [baseSession],
    getSession: (id) => (id === baseSession.id ? baseSession : undefined),
    searchStore: () => [],
    projectedMessages: () => [],
    headSeq: () => 1,
    loadNative: async () => {
      logCalls += 1;
      return native;
    },
    now: () => 0,
  });
  const logPointer = await logRuntime.resolvePointer({
    sessionId: 's1',
    view: 'full',
    startLine: 1,
    endLine: 1,
    source: 'dirijen-log',
  });
  assert.equal(logCalls, 0);
  assert.equal(logPointer.source, 'dirijen-log');

  // Explicit native source honors the override even when the projection is non-empty,
  // and a second resolve reuses the cached native transcript.
  let explicitCalls = 0;
  const explicitRuntime = createRecallRuntime({
    listSessions: () => [baseSession],
    getSession: (id) => (id === baseSession.id ? baseSession : undefined),
    searchStore: () => [],
    projectedMessages: () => projected,
    headSeq: () => 1,
    loadNative: async () => {
      explicitCalls += 1;
      return native;
    },
    now: () => 0,
  });
  const nativePointer = { sessionId: 's1', view: 'full' as const, startLine: 1, endLine: 20 };
  const first = await explicitRuntime.resolvePointer({ ...nativePointer, source: 'native:a1' });
  assert.equal(first.source, 'native:a1');
  assert.ok(first.markdown.includes('native line'));
  assert.equal(explicitCalls, 1);
  const cached = await explicitRuntime.resolvePointer({ ...nativePointer, source: 'native:a1' });
  assert.equal(cached.source, 'native:a1');
  assert.equal(explicitCalls, 1);

  // Failed native load falls back to the projected log with exactly one load attempt.
  let failedCalls = 0;
  const fallbackRuntime = createRecallRuntime({
    listSessions: () => [baseSession],
    getSession: (id) => (id === baseSession.id ? baseSession : undefined),
    searchStore: () => [],
    projectedMessages: () => [],
    headSeq: () => 1,
    loadNative: async () => {
      failedCalls += 1;
      return undefined;
    },
    now: () => 0,
  });
  const fallback = await fallbackRuntime.resolvePointer({
    sessionId: 's1',
    view: 'full',
    startLine: 1,
    endLine: 1,
  });
  assert.equal(fallback.source, 'dirijen-log');
  assert.equal(failedCalls, 1, 'fallback attempts loadNative once, not twice');

  const decision = (
    source: 'dirijen-log' | 'native:a1' | undefined,
    adopted: boolean,
    nativeId: string | null,
  ) =>
    resolveTranscriptSourceDecision({
      session: makeSession({ id: 's', nativeId, ...(adopted ? { adopted: true } : {}) }),
      projectedLength: adopted ? 1 : 0,
      ...(source !== undefined ? { requestedSource: source } : {}),
    });
  assert.equal(decision('dirijen-log', true, 'n1'), 'log');
  assert.equal(decision('native:a1', false, null), 'log');
  assert.equal(decision('native:a1', false, 'n1'), 'native');
  assert.equal(decision(undefined, true, 'n1'), 'native');
  assert.equal(decision(undefined, false, null), 'log');
});
