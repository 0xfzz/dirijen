/**
 * The bounded handle pool: LRU eviction at `maxOpenHandles`, idle-TTL sweep on
 * `open()`, and pinned handles that are never evicted. Driven by a synthetic
 * adapter (the pattern in `adapter-registry.test.ts`) and a fake clock.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createCtx } from '@dirijen/platform';
import type { AdapterCtx, AgentEvent, Session } from '@dirijen/protocol';
import { type AgentAdapter, defineAdapter } from '@dirijen/protocol/adapter';
import { createHandlePool, launchFor } from '../src/sessions/session/handles.ts';

interface World {
  adapter: AgentAdapter;
  /** Session ids whose handle `close()` ran, in order. */
  closed: string[];
  ctx: AdapterCtx;
  advance(ms: number): void;
}

function world(opts: { pinned?: ReadonlySet<string> } = {}): {
  world: World;
  poolOptions: Parameters<typeof createHandlePool>[2];
} {
  let now = 1_000_000;
  const real = createCtx({ quiet: true });
  const ctx: AdapterCtx = { ...real, clock: { now: () => now } };
  const closed: string[] = [];

  const adapter: AgentAdapter = defineAdapter({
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
    async openSession(launch) {
      return {
        nativeId: null,
        async *send(): AsyncIterable<AgentEvent> {
          yield { type: 'turn.completed', stopReason: 'end_turn' };
        },
        async setModel() {
          // Records nothing: only `lastUsedAt` refresh matters here.
        },
        async close() {
          closed.push(launch.sessionId);
        },
      };
    },
  });

  return {
    world: {
      adapter,
      closed,
      ctx,
      advance: (ms) => {
        now += ms;
      },
    },
    poolOptions: {
      isPinned: (sessionId) => opts.pinned?.has(sessionId) ?? false,
    },
  };
}

const makeSession = (id: string): Session => ({
  id,
  adapterId: 'synthetic',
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

test('LRU: opening past maxOpenHandles evicts the least-recently-used unpinned handle', async () => {
  const { world: w, poolOptions } = world();
  const pool = createHandlePool(w.ctx, undefined, {
    ...poolOptions,
    maxOpenHandles: 2,
    idleHandleTtlMs: 600_000,
  });
  try {
    const a = makeSession('ses_a');
    const b = makeSession('ses_b');
    const c = makeSession('ses_c');

    await pool.open(a, w.adapter, launchFor(a, undefined));
    w.advance(10);
    await pool.open(b, w.adapter, launchFor(b, undefined));
    w.advance(10);
    // Touch `a` through the turn path: it is now more recent than `b`.
    const reused = await pool.resolveForTurn(a, w.adapter, launchFor(a, undefined));
    assert.equal(reused, pool.get('ses_a'));

    await pool.open(c, w.adapter, launchFor(c, undefined));
    assert.deepEqual(w.closed, ['ses_b'], 'the LRU handle was closed to make room');
    assert.equal(pool.get('ses_b'), undefined);
    assert.ok(pool.get('ses_a'));
    assert.ok(pool.get('ses_c'));
  } finally {
    await pool.closeAll();
  }
});

test('idle TTL: open() sweeps handles idle past the TTL; use refreshes the deadline', async () => {
  const { world: w, poolOptions } = world();
  const pool = createHandlePool(w.ctx, undefined, {
    ...poolOptions,
    maxOpenHandles: 10,
    idleHandleTtlMs: 1_000,
  });
  try {
    const a = makeSession('ses_a');
    const b = makeSession('ses_b');
    const c = makeSession('ses_c');

    await pool.open(a, w.adapter, launchFor(a, undefined));
    w.advance(800);
    // `ensure` returns the existing handle and restarts its idle clock.
    assert.equal(await pool.ensure(a, w.adapter), pool.get('ses_a'));
    w.advance(100);
    await pool.open(b, w.adapter, launchFor(b, undefined));
    w.advance(200);
    // a: idle 300ms (refreshed by ensure) — alive. b: idle 200ms — alive.
    await pool.open(c, w.adapter, launchFor(c, undefined));
    assert.deepEqual(w.closed, [], 'nothing was idle a full TTL yet');

    w.advance(1_000);
    // Now a, b and c are all past the TTL; opening a fourth sweeps all three.
    const d = makeSession('ses_d');
    await pool.open(d, w.adapter, launchFor(d, undefined));
    assert.deepEqual([...w.closed].sort(), ['ses_a', 'ses_b', 'ses_c']);
    assert.equal(pool.get('ses_a'), undefined);
    assert.ok(pool.get('ses_d'));
  } finally {
    await pool.closeAll();
  }
});

test('pinned handles are never LRU-evicted nor TTL-swept', async () => {
  const pinned = new Set(['ses_a']);
  const { world: w, poolOptions } = world({ pinned });
  const pool = createHandlePool(w.ctx, undefined, {
    ...poolOptions,
    maxOpenHandles: 2,
    idleHandleTtlMs: 1_000,
  });
  try {
    const a = makeSession('ses_a');
    const b = makeSession('ses_b');
    const c = makeSession('ses_c');
    const d = makeSession('ses_d');

    await pool.open(a, w.adapter, launchFor(a, undefined));
    w.advance(10);
    await pool.open(b, w.adapter, launchFor(b, undefined));

    // Pool is full and `a` is least-recently-used, but pinned: `b` goes instead.
    await pool.open(c, w.adapter, launchFor(c, undefined));
    assert.deepEqual(w.closed, ['ses_b']);
    assert.ok(pool.get('ses_a'));
    assert.equal(pool.get('ses_b'), undefined);

    // Even far past the idle TTL, a pinned handle survives the sweep on open.
    w.advance(60_000);
    await pool.open(d, w.adapter, launchFor(d, undefined));
    assert.ok(pool.get('ses_a'), 'pinned handle was not swept');
    assert.ok(!w.closed.includes('ses_a'));
    assert.deepEqual([...w.closed].sort(), ['ses_b', 'ses_c']);
  } finally {
    await pool.closeAll();
  }
});

test('applyLive refreshes lastUsedAt so an active handle survives the sweep', async () => {
  const { world: w, poolOptions } = world();
  const pool = createHandlePool(w.ctx, undefined, {
    ...poolOptions,
    maxOpenHandles: 10,
    idleHandleTtlMs: 1_000,
  });
  try {
    const a = makeSession('ses_a');
    const b = makeSession('ses_b');

    await pool.open(a, w.adapter, launchFor(a, undefined));
    w.advance(900);
    await pool.applyLive('ses_a', 'model', 'model-1');
    w.advance(200);
    // a has been idle only 200ms since the live apply; opening b sweeps nothing.
    await pool.open(b, w.adapter, launchFor(b, undefined));
    assert.deepEqual(w.closed, []);
    assert.ok(pool.get('ses_a'));
  } finally {
    await pool.closeAll();
  }
});

test('concurrent ensure and resolveForTurn share one openSession call', async () => {
  const { world: w, poolOptions } = world();
  let openCalls = 0;
  let releaseOpen!: () => void;
  const openGate = new Promise<void>((resolve) => {
    releaseOpen = resolve;
  });

  const adapter: AgentAdapter = {
    ...w.adapter,
    async openSession(launch) {
      openCalls += 1;
      const idx = openCalls;
      await openGate;
      return {
        nativeId: `nat_${idx}`,
        async *send(): AsyncIterable<AgentEvent> {
          yield { type: 'turn.completed', stopReason: 'end_turn' };
        },
        async setModel() {},
        async close() {
          w.closed.push(`${launch.sessionId}:${idx}`);
        },
      };
    },
  };

  const pool = createHandlePool(w.ctx, undefined, poolOptions);
  try {
    const s = makeSession('ses_race');
    const warmupPromise = pool.ensure(s, adapter);
    const turnPromise = pool.resolveForTurn(s, adapter, {
      ...launchFor(s, undefined),
      model: 'next-model',
    });

    releaseOpen();
    const [warmed, turned] = await Promise.all([warmupPromise, turnPromise]);

    assert.equal(openCalls, 1, 'concurrent warmup and prompt open only one subprocess');
    assert.equal(turned, warmed);
    assert.equal(s.nativeId, 'nat_1');
  } finally {
    await pool.closeAll();
  }
});

test('close during an in-flight open tears down the newly opened handle', async () => {
  const { world: w, poolOptions } = world();
  let openedNotified!: () => void;
  const openStarted = new Promise<void>((resolve) => {
    openedNotified = resolve;
  });
  let releaseOpen!: () => void;
  const openGate = new Promise<void>((resolve) => {
    releaseOpen = resolve;
  });

  const adapter: AgentAdapter = {
    ...w.adapter,
    async openSession(launch) {
      openedNotified();
      await openGate;
      return {
        nativeId: 'nat_aborted',
        async *send(): AsyncIterable<AgentEvent> {
          yield { type: 'turn.completed', stopReason: 'end_turn' };
        },
        async close() {
          w.closed.push(launch.sessionId);
        },
      };
    },
  };

  const pool = createHandlePool(w.ctx, undefined, poolOptions);
  try {
    const s = makeSession('ses_abort');
    const openPromise = pool.ensure(s, adapter);
    await openStarted;
    const closePromise = pool.close(s.id);
    releaseOpen();

    await assert.rejects(openPromise, /closed while opening/);
    await closePromise;
    assert.equal(pool.get(s.id), undefined);
    assert.deepEqual(w.closed, ['ses_abort']);
  } finally {
    await pool.closeAll();
  }
});
