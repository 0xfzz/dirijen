/**
 * Deterministic Effect lifecycle guarantees inside the runtime: TestClock-driven
 * handle deadlines/grace timers, attention timeouts/aborts, recall cancellation,
 * and turn shutdown/settlement ordering.
 */

import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createCtx } from '@dirijen/platform';
import type { AdapterCtx, AgentAdapter, AgentEvent, Session } from '@dirijen/protocol';
import { defineAdapter } from '@dirijen/protocol/adapter';
import { Effect, Exit, Scope } from 'effect';
import { TestClock } from 'effect/testing';
import { createAttentionRouter } from '../src/attention.ts';
import { createBus } from '../src/bus.ts';
import { createPolicy } from '../src/policy.ts';
import { createRecallRuntime } from '../src/recall-runtime.ts';
import { createRegistry } from '../src/registry.ts';
import { createHandlePool } from '../src/sessions/session/handles.ts';
import { createLifecycle } from '../src/sessions/session/lifecycle.ts';
import { createModelCatalog } from '../src/sessions/session/models.ts';
import { createEventReducer } from '../src/sessions/session/reducer.ts';
import { createTurnRunner } from '../src/sessions/session/turn.ts';
import { createStore } from '../src/store.ts';

const makeSession = (id: string, adapterId = 'synthetic'): Session => ({
  id,
  adapterId,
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
  lastSeq: 0,
  pendingAttention: [],
  generation: 0,
  preAuthorized: false,
  onNoAnswer: 'deny',
  preAuthorize: null,
});

async function makeClock(): Promise<{
  clock: TestClock.TestClock;
  close(): Promise<void>;
}> {
  const scope = Scope.makeUnsafe();
  const clock = await Effect.runPromise(TestClock.make().pipe(Scope.provide(scope)));
  return {
    clock,
    close: () => Effect.runPromise(Scope.close(scope, Exit.void)),
  };
}

async function flushMicrotasks(rounds = 40): Promise<void> {
  for (let i = 0; i < rounds; i += 1) await Promise.resolve();
}

async function waitFor(predicate: () => boolean, label: string): Promise<void> {
  for (let i = 0; i < 200; i += 1) {
    if (predicate()) return;
    await Promise.resolve();
  }
  assert.fail(`condition did not settle: ${label}`);
}

function makeAdapter(run?: AgentAdapter['run'], openSession?: AgentAdapter['openSession']): AgentAdapter {
  return defineAdapter({
    id: 'synthetic',
    name: 'Synthetic Harness',
    tier: 'T1',
    auth: { allowed: ['none'], orchestratorConsumerOAuth: 'allowed', requiresUnmodifiedBinary: false },
    capabilities: { streaming: true, resume: true },
    attention: { structured: false },
    onNoAnswer: 'deny',
    probe: async () => ({ installed: true, binary: 'synthetic', version: '1', auth: { state: 'unknown' } }),
    async *run(): AsyncIterable<AgentEvent> {
      yield { type: 'turn.completed', stopReason: 'end_turn' };
    },
    ...(openSession !== undefined ? { openSession } : {}),
    ...(run !== undefined ? { run } : {}),
  });
}

test('handle open timeout uses TestClock, interrupts the waiter, and closes a late handle', async () => {
  const { clock, close: closeClock } = await makeClock();
  const closed: string[] = [];
  const ctx: AdapterCtx = createCtx({ quiet: true });
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const adapter = makeAdapter(undefined, async (launch) => {
    await gate;
    return {
      nativeId: null,
      async *send(): AsyncIterable<AgentEvent> {},
      async close() {
        closed.push(launch.sessionId);
      },
    };
  });
  const pool = createHandlePool(ctx, undefined, { openTimeoutMs: 50, clock });
  try {
    const session = makeSession('ses_timeout');
    const pending = pool.ensure(session, adapter);
    const outcome = pending.then(
      (value) => ({ ok: true as const, value }),
      (error: unknown) => ({ ok: false as const, error }),
    );
    await flushMicrotasks();
    await Effect.runPromise(clock.adjust(50));
    await flushMicrotasks();
    const result = await outcome;
    assert.equal(result.ok, false);
    assert.match(String(result.error), /timed out after 50ms/);
    assert.equal(pool.get('ses_timeout'), undefined);
    release();
    await waitFor(() => closed.length === 1, 'late handle close');
    assert.deepEqual(closed, ['ses_timeout']);
  } finally {
    await pool.closeAll();
    await closeClock();
  }
});

test('closing while an open is pending interrupts it and closes the late handle', async () => {
  const ctx: AdapterCtx = createCtx({ quiet: true });
  const closed: string[] = [];
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const adapter = makeAdapter(undefined, async (launch) => {
    await gate;
    return {
      nativeId: null,
      async *send(): AsyncIterable<AgentEvent> {},
      async close() {
        closed.push(launch.sessionId);
      },
    };
  });
  const pool = createHandlePool(ctx, undefined, { openTimeoutMs: 10_000 });
  try {
    const session = makeSession('ses_close_pending');
    const pending = pool.ensure(session, adapter);
    const outcome = pending.then(
      (value) => ({ ok: true as const, value }),
      (error: unknown) => ({ ok: false as const, error }),
    );
    await flushMicrotasks();
    await pool.close('ses_close_pending');
    const result = await outcome;
    assert.equal(result.ok, false);
    assert.match(String(result.error), /closed while opening/);
    assert.equal(pool.get('ses_close_pending'), undefined);
    release();
    await waitFor(() => closed.length === 1, 'late handle close after close');
    assert.deepEqual(closed, ['ses_close_pending']);
  } finally {
    await pool.closeAll();
  }
});

test('grace-close timers fire under TestClock and clearGraceTimer cancels them', async () => {
  const { clock, close: closeClock } = await makeClock();
  const closed: string[] = [];
  const ctx: AdapterCtx = createCtx({ quiet: true });
  const adapter = makeAdapter(undefined, async (launch) => ({
    nativeId: null,
    async *send(): AsyncIterable<AgentEvent> {},
    async close() {
      closed.push(launch.sessionId);
    },
  }));
  const pool = createHandlePool(ctx, undefined, { clock });
  try {
    const kept = makeSession('ses_kept');
    const reaped = makeSession('ses_reaped');
    await pool.ensure(kept, adapter);
    await pool.ensure(reaped, adapter);

    pool.scheduleGraceClose(kept.id, 100);
    pool.clearGraceTimer(kept.id);
    pool.scheduleGraceClose(reaped.id, 100);
    await flushMicrotasks();
    await Effect.runPromise(clock.adjust(99));
    await flushMicrotasks();
    assert.deepEqual(closed, []);
    await Effect.runPromise(clock.adjust(1));
    await waitFor(() => closed.length > 0, 'grace close');
    assert.deepEqual(closed, ['ses_reaped']);
    assert.ok(pool.get('ses_kept'));
    assert.equal(pool.get('ses_reaped'), undefined);
  } finally {
    await pool.closeAll();
    await closeClock();
  }
});

test('attention timeout and abort settle waiters under TestClock', async () => {
  const { clock, close: closeClock } = await makeClock();
  const dir = await mkdtemp(join(tmpdir(), 'runtime-attention-'));
  const ctx = createCtx({ quiet: true });
  const store = createStore(ctx, { dir });
  await store.load();
  const bus = createBus({ now: () => clock.currentTimeMillisUnsafe() });
  const policy = createPolicy();
  const router = createAttentionRouter({ ctx, store, bus, policy, clock });
  try {
    const session = makeSession('ses_attention');
    store.putSession(session);

    const timeoutRequest = router.raise({
      sessionId: session.id,
      generation: session.generation,
      adapterId: session.adapterId,
      parentSessionId: null,
      draft: { kind: 'permission', title: 'Timeout me', canDefer: false },
    });
    const timeoutPromise = router.awaitAnswer(timeoutRequest.id, {
      onNoAnswer: 'cancel',
      timeoutMs: 100,
      interactive: true,
    });
    await flushMicrotasks();
    await Effect.runPromise(clock.adjust(100));
    await flushMicrotasks();
    const timedOut = await timeoutPromise;
    assert.deepEqual(timedOut, { type: 'cancelled' });
    assert.equal(router.get(timeoutRequest.id)?.phase, 'answered');

    const abortRequest = router.raise({
      sessionId: session.id,
      generation: session.generation,
      adapterId: session.adapterId,
      parentSessionId: null,
      draft: { kind: 'permission', title: 'Abort me', canDefer: false },
    });
    const controller = new AbortController();
    const abortPromise = router.awaitAnswer(abortRequest.id, {
      signal: controller.signal,
      onNoAnswer: 'deny',
      timeoutMs: 1000,
      interactive: true,
    });
    await flushMicrotasks();
    controller.abort(new Error('turn saw abort'));
    const aborted = await abortPromise;
    assert.deepEqual(aborted, { type: 'cancelled' });
    assert.equal(router.get(abortRequest.id)?.phase, 'answered');
    // The canceled timeout must not later resurrect or change the outcome.
    await Effect.runPromise(clock.adjust(1000));
    await flushMicrotasks();
    assert.deepEqual(router.get(abortRequest.id)?.outcome, { type: 'cancelled' });
  } finally {
    await store.close?.();
    await closeClock();
    await rm(dir, { recursive: true, force: true });
  }
});

test('recall cancellation propagates the caller signal and stops waiting on loadNative', async () => {
  const self = makeSession('ses_self');
  const target = {
    ...makeSession('ses_target', 'synthetic'),
    nativeId: 'native_target',
  };
  let capturedSignal: AbortSignal | undefined;
  const recall = createRecallRuntime({
    listSessions: () => [self, target],
    getSession: (id) => (id === target.id ? target : id === self.id ? self : undefined),
    searchStore: () => [],
    projectedMessages: () => [],
    headSeq: () => 0,
    loadNative: (_session, signal) => {
      capturedSignal = signal;
      return new Promise(() => {});
    },
    now: () => 0,
  });
  const controller = new AbortController();
  const pending = recall.recallForPrompt({
    session: self,
    text: 'why did this happen?',
    opts: { timeoutMs: 5_000 },
    explicitContext: [{ sessionId: target.id }],
    signal: controller.signal,
  });
  await waitFor(() => capturedSignal !== undefined, 'loadNative entered');
  controller.abort(new Error('turn cancelled'));
  const outcome = await pending;
  assert.equal(capturedSignal?.aborted, true);
  assert.equal(outcome.event?.type, 'recall.skipped');
  assert.equal(outcome.event?.reason, 'error');
});

async function createTurnHarness(adapter: AgentAdapter): Promise<{
  dir: string;
  session: Session;
  turns: ReturnType<typeof createTurnRunner>;
  close(): Promise<void>;
}> {
  const dir = await mkdtemp(join(tmpdir(), 'runtime-turn-'));
  const ctx = createCtx({ quiet: true });
  const store = createStore(ctx, { dir });
  await store.load();
  const bus = createBus({ now: () => 0 });
  const policy = createPolicy();
  const router = createAttentionRouter({ ctx, store, bus, policy });
  const lifecycle = createLifecycle({ ctx, store, bus, strict: true });
  const registry = createRegistry();
  registry.register(adapter);
  const models = createModelCatalog({ ctx, registry });
  const reduce = createEventReducer({ bus, lifecycle, models });
  const turns = createTurnRunner({ ctx, bus, router, lifecycle, reduce, interactive: false });
  const session = makeSession('ses_turn', adapter.id);
  store.putSession(session);
  return {
    dir,
    session,
    turns,
    async close() {
      await turns.closeAll();
      await store.close?.();
      await rm(dir, { recursive: true, force: true });
    },
  };
}

test('abortAll interrupts the turn fiber, returns the iterator, and settles as cancelled', async () => {
  let startedResolve!: () => void;
  const started = new Promise<void>((resolve) => {
    startedResolve = resolve;
  });
  let finalized = false;
  const adapter = makeAdapter(async function* (options) {
    startedResolve();
    try {
      yield { type: 'text.delta', text: 'working' };
      await new Promise<void>((resolve) => {
        if (options.signal?.aborted) resolve();
        else options.signal?.addEventListener('abort', () => resolve(), { once: true });
      });
      yield { type: 'turn.completed', stopReason: 'end_turn' };
    } finally {
      finalized = true;
    }
  });
  const harness = await createTurnHarness(adapter);
  try {
    const startedTurn = harness.turns.start(harness.session, adapter, 'slow', {});
    const running = startedTurn.run();
    await started;
    await harness.turns.abortAll('test abort');
    const turn = await running;
    assert.equal(finalized, true);
    assert.equal(turn.stopReason, 'cancelled');
    assert.equal(harness.session.state, 'cancelled');
    assert.equal(harness.turns.isRunning(harness.session.id), false);
    await harness.turns.settled(harness.session.id);
  } finally {
    await harness.close();
  }
});

test('closeAll aborts live turns before closing their handles', async () => {
  let finalized = false;
  const adapter = makeAdapter(async function* (options) {
    try {
      yield { type: 'text.delta', text: 'working' };
      await new Promise<void>((resolve) => {
        if (options.signal?.aborted) resolve();
        else options.signal?.addEventListener('abort', () => resolve(), { once: true });
      });
    } finally {
      finalized = true;
    }
  });
  const harness = await createTurnHarness(adapter);
  try {
    const startedTurn = harness.turns.start(harness.session, adapter, 'slow', {});
    const running = startedTurn.run();
    await flushMicrotasks();
    await harness.turns.closeAll();
    const turn = await running;
    assert.equal(finalized, true);
    assert.equal(turn.stopReason, 'cancelled');
    assert.equal(harness.turns.isRunning(harness.session.id), false);
  } finally {
    await harness.close();
  }
});

test('repeated turns remove listeners from the caller abort signal', async () => {
  const external = new AbortController();
  let added = 0;
  let removed = 0;
  type Listener = Parameters<typeof external.signal.addEventListener>[1];
  type ListenerOptions = Parameters<typeof external.signal.addEventListener>[2];
  const counted = {
    get aborted() {
      return external.signal.aborted;
    },
    get reason() {
      return external.signal.reason;
    },
    addEventListener(type: string, listener: Listener, options?: ListenerOptions) {
      added += 1;
      external.signal.addEventListener(type, listener, options);
    },
    removeEventListener(type: string, listener: Listener, options?: ListenerOptions) {
      removed += 1;
      external.signal.removeEventListener(type, listener, options);
    },
    throwIfAborted() {
      external.signal.throwIfAborted();
    },
  } as unknown as AbortSignal;
  const adapter = makeAdapter(async function* () {
    yield { type: 'turn.completed', stopReason: 'end_turn' };
  });
  const harness = await createTurnHarness(adapter);
  try {
    for (let i = 0; i < 4; i += 1) {
      const started = harness.turns.start(harness.session, adapter, `turn ${i}`, { signal: counted });
      const turn = await started.run();
      assert.equal(turn.stopReason, 'end_turn');
    }
  } finally {
    await harness.close();
  }
  assert.equal(added, 4);
  assert.equal(removed, 4, 'each settled turn releases its external signal listener');
});

test('recall timeout returns the skipped fallback and ignores late native completion', async () => {
  const self = makeSession('ses_self_timeout');
  const target = {
    ...makeSession('ses_target_timeout', 'synthetic'),
    nativeId: 'native_target_timeout',
  };
  let resolveLate: ((value: undefined) => void) | undefined;
  let loadCount = 0;
  const recall = createRecallRuntime({
    listSessions: () => [self, target],
    getSession: (id) => (id === target.id ? target : id === self.id ? self : undefined),
    searchStore: () => [],
    projectedMessages: () => [],
    headSeq: () => 0,
    loadNative: () => {
      loadCount += 1;
      return new Promise<undefined>((resolve) => {
        resolveLate = resolve;
      });
    },
    now: () => 0,
  });
  const outcome = await recall.recallForPrompt({
    session: self,
    text: 'summarize the prior session',
    opts: { timeoutMs: 10 },
    explicitContext: [{ sessionId: target.id }],
  });
  assert.equal(outcome.event?.type, 'recall.skipped');
  if (outcome.event?.type === 'recall.skipped') assert.equal(outcome.event.reason, 'timeout');
  assert.match(outcome.context ?? '', /ses_target_timeout/);
  assert.equal(loadCount, 1);
  resolveLate?.(undefined);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(outcome.event?.type, 'recall.skipped');
});
