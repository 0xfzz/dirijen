/**
 * Live usage telemetry: the session's `usage` field is what a client's context
 * meter reads, so its merge rules are part of the observable contract.
 *
 * The property under test is the one a live harness exposed: a `usage` event is
 * a PARTIAL report, and harnesses differ in how honest they are about that.
 * one wrapper lists every field it knows (`inputTokens: undefined` included),
 * another sends the window only on the turn's final line. A naive `{...old, ...new}`
 * merge lets any of those erase a figure an earlier report established, and the
 * meter then loses its denominator (or its numerator) mid-turn — the reading
 * looks frozen, not partial.
 */

import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { AgentEvent, AgentSession, QuotaWindow, Session, Usage } from '@dirijen/protocol';
import { defineAdapter } from '@dirijen/protocol/adapter';
import { createDirijen } from '@dirijen/runtime';
import { createBus } from '../src/bus.ts';
import type { Lifecycle } from '../src/sessions/session/lifecycle.ts';
import type { ModelCatalog } from '../src/sessions/session/models.ts';
import { createEventReducer } from '../src/sessions/session/reducer.ts';

/** The smallest complete session the reducer's telemetry handlers touch. */
function session(usage?: Session['usage']): Session {
  return {
    id: 'ses_telemetry',
    adapterId: 'test',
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
    ...(usage === undefined ? {} : { usage }),
  };
}

function reducer(onTouch?: (s: Session) => void) {
  const lifecycle: Lifecycle = {
    require: (id) => {
      throw new Error(`unexpected require(${id})`);
    },
    touch: (s) => onTouch?.(s),
    setState: () => {},
    settleState: () => {},
    recoverState: () => {},
  };
  const models: ModelCatalog = {
    list: async () => [],
    assertKnown: async () => {},
    learn: () => {},
    invalidate: () => {},
  };
  return createEventReducer({ bus: createBus({ now: () => 0 }), lifecycle, models });
}

type UsageReport = { [K in keyof Usage]?: number | undefined };
const usageEvent = (usage: UsageReport): AgentEvent => ({ type: 'usage', ...usage }) as AgentEvent;
type QuotaReport = Omit<Partial<QuotaWindow>, 'status'> & { status?: QuotaWindow['status'] };
const quotaEvent = (window: QuotaReport, includeStatus = true): AgentEvent =>
  ({
    type: 'quota',
    ...(includeStatus ? { status: 'allowed' as const } : {}),
    ...window,
  }) as AgentEvent;

test('a partial usage report never erases a figure an earlier one established', () => {
  const fold = reducer();
  const s = session();

  fold(s, usageEvent({ inputTokens: 10, outputTokens: 4, contextTokens: 29_396, contextWindow: 1_000_000 }));
  // The shape a fully-listed report takes: every key present, unreadable ones as `undefined`.
  fold(
    s,
    usageEvent({
      inputTokens: 2,
      outputTokens: undefined,
      contextTokens: undefined,
      contextWindow: undefined,
    }),
  );

  assert.deepEqual(s.usage, {
    inputTokens: 2,
    outputTokens: 4,
    contextTokens: 29_396,
    contextWindow: 1_000_000,
  });
});

test('an all-undefined report is a no-op, not a reset to empty', () => {
  const fold = reducer();
  const s = session({ contextTokens: 40, contextWindow: 200_000 });
  fold(s, usageEvent({ contextTokens: undefined, contextWindow: undefined }));
  assert.deepEqual(s.usage, { contextTokens: 40, contextWindow: 200_000 });
});

test('a report with nothing readable and no history leaves usage unset', () => {
  const fold = reducer();
  const s = session();
  fold(s, usageEvent({ contextTokens: undefined }));
  assert.equal(s.usage, undefined, 'an unknown reading is absent, never a zeroed one');
});

test('a completed compaction moves the numerator and keeps the denominator', () => {
  const fold = reducer();
  const s = session({ contextTokens: 64_000, contextWindow: 200_000 });

  fold(s, { type: 'compaction', status: 'started' });
  assert.equal(s.usage?.contextTokens, 64_000, 'starting a compaction changes no figure');

  fold(s, {
    type: 'compaction',
    status: 'completed',
    tokensBefore: 64_000,
    tokensAfter: 18_500,
  });
  assert.deepEqual(s.usage, { contextTokens: 18_500, contextWindow: 200_000 });
});

test('a completed compaction without counts clears the stale reading, keeps the window', () => {
  const fold = reducer();
  const s = session({ contextTokens: 64_000, contextWindow: 200_000, outputTokens: 9 });
  fold(s, { type: 'compaction', status: 'completed' });
  // The held figure measured the pre-compaction context; showing it would
  // report the old size (and its growth) as if nothing had been freed.
  assert.deepEqual(s.usage, { contextWindow: 200_000, outputTokens: 9 });
});

test('cache-write and reasoning figures merge like every other usage field', () => {
  const fold = reducer();
  const s = session();

  fold(s, usageEvent({ cacheWriteTokens: 1_024, reasoningTokens: 72 }));
  fold(s, usageEvent({ cacheWriteTokens: undefined, reasoningTokens: 80 }));

  assert.deepEqual(s.usage, { cacheWriteTokens: 1_024, reasoningTokens: 80 });
});

test('rate-limit windows merge per window, and partial reports keep earlier figures', () => {
  const fold = reducer();
  const s = session();

  fold(s, quotaEvent({ limitType: 'short', windowSeconds: 18_000, usedPercent: 40, resetsAt: 1_000_000 }));
  fold(s, quotaEvent({ limitType: 'weekly', windowSeconds: 604_800, usedPercent: 32, resetsAt: 2_000_000 }));
  // A partial report for the short window updates only what it carries.
  fold(s, quotaEvent({ limitType: 'short', windowSeconds: 18_000, usedPercent: 55 }));

  assert.deepEqual(s.quota, [
    { status: 'allowed', limitType: 'short', windowSeconds: 18_000, usedPercent: 55, resetsAt: 1_000_000 },
    { status: 'allowed', limitType: 'weekly', windowSeconds: 604_800, usedPercent: 32, resetsAt: 2_000_000 },
  ]);
});

test('window identity is composite: same duration under another label is another window', () => {
  const fold = reducer();
  const s = session();

  fold(s, quotaEvent({ limitType: 'group-a', windowSeconds: 604_800, usedPercent: 10 }));
  fold(s, quotaEvent({ limitType: 'group-b', windowSeconds: 604_800, usedPercent: 90 }));

  assert.equal(s.quota?.length, 2, 'two groups may each carry a weekly window');
  assert.deepEqual(
    s.quota?.map((w) => w.usedPercent),
    [10, 90],
  );
});

test('a not-in-effect window folds in without a percent, and re-enables when measured again', () => {
  const fold = reducer();
  const s = session();

  fold(s, quotaEvent({ limitType: 'short', windowSeconds: 18_000, usedPercent: 40 }));
  // The window stops applying: the report carries the fact and no percent.
  fold(s, quotaEvent({ limitType: 'short', windowSeconds: 18_000, disabled: true }));
  assert.deepEqual(s.quota, [
    { status: 'allowed', limitType: 'short', windowSeconds: 18_000, usedPercent: 40, disabled: true },
  ]);

  // It applies again with a fresh measurement: the flag clears, the percent moves.
  fold(s, quotaEvent({ limitType: 'short', windowSeconds: 18_000, disabled: false, usedPercent: 5 }));
  assert.deepEqual(s.quota, [
    { status: 'allowed', limitType: 'short', windowSeconds: 18_000, usedPercent: 5, disabled: false },
  ]);
});

test('a quota report that omits status keeps the window status it had', () => {
  const fold = reducer();
  const s = session();

  fold(s, {
    type: 'quota',
    status: 'warning',
    limitType: 'short',
    windowSeconds: 18_000,
    usedPercent: 90,
  });
  // A malformed/partial runtime report with no status must not wipe it to undefined.
  fold(s, quotaEvent({ limitType: 'short', windowSeconds: 18_000, usedPercent: 95 }, false));

  assert.deepEqual(s.quota, [
    { status: 'warning', limitType: 'short', windowSeconds: 18_000, usedPercent: 95 },
  ]);
});

test('folding a quota report never edits the array a subscriber already holds', () => {
  const fold = reducer();
  const s = session();

  fold(s, { type: 'quota', status: 'allowed', limitType: 'short', usedPercent: 10 });
  const handedOut = s.quota;
  fold(s, { type: 'quota', status: 'allowed', limitType: 'short', usedPercent: 20 });

  assert.deepEqual(handedOut, [{ status: 'allowed', limitType: 'short', usedPercent: 10 }]);
  assert.equal(s.quota?.[0]?.usedPercent, 20);
  assert.notEqual(s.quota, handedOut);
});

test('turn.completed merges its own partial usage and persists the session', () => {
  const touched: Session[] = [];
  const fold = reducer((s) => touched.push(s));
  const s = session({ contextTokens: 100, contextWindow: 50_000 });

  fold(s, {
    type: 'turn.completed',
    stopReason: 'end_turn',
    usage: { inputTokens: 7, outputTokens: 3 },
  });

  assert.deepEqual(s.usage, { contextTokens: 100, contextWindow: 50_000, inputTokens: 7, outputTokens: 3 });
  assert.equal(touched.length, 1, 'the final reading is written through to the store');
});

function telemetryAdapter() {
  const handle: AgentSession = {
    nativeId: 'nat-telemetry',
    async bootstrap(): Promise<AgentEvent[]> {
      return [
        {
          type: 'config',
          options: [
            {
              id: 'thinkingLevel',
              name: 'Thinking level',
              category: 'thought',
              type: 'select',
              current: 'low',
              choices: [
                { value: 'low', name: 'Low' },
                { value: 'high', name: 'High' },
              ],
            },
          ],
        },
        { type: 'usage', contextWindow: 200_000 },
      ];
    },
    async *send(): AsyncIterable<AgentEvent> {
      yield { type: 'session.started', sessionId: 'nat-telemetry' };
      yield { type: 'usage', contextTokens: 44_000, contextWindow: 200_000 };
      yield { type: 'turn.completed', stopReason: 'end_turn' };
    },
    async setModel(model: string): Promise<AgentEvent[]> {
      if (model === 'm2') return [{ type: 'usage', contextWindow: 1_000_000 }];
      return [];
    },
    async close() {},
  };
  return defineAdapter({
    id: 'telemetry-live',
    name: 'Telemetry Live',
    auth: { allowed: ['none'], orchestratorConsumerOAuth: 'allowed', requiresUnmodifiedBinary: false },
    capabilities: { streaming: true, resume: true, selectModel: true, effort: true },
    probe: async () => ({
      installed: true,
      binary: 'telemetry-live',
      version: '1',
      auth: { state: 'unknown' },
    }),
    models: async () => [
      { id: 'm1', name: 'M1', contextWindow: 200_000 },
      { id: 'm2', name: 'M2', contextWindow: 1_000_000 },
      { id: 'm3', name: 'M3', contextWindow: 500_000 },
    ],
    async *run() {
      yield { type: 'turn.completed', stopReason: 'end_turn' };
    },
    async openSession() {
      return handle;
    },
  });
}

async function withTelemetryRuntime(run: (d: Awaited<ReturnType<typeof createDirijen>>) => Promise<void>) {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-telemetry-'));
  const d = await createDirijen({
    stateDir: join(dir, 'state'),
    adapters: [telemetryAdapter()],
    interactive: false,
  });
  try {
    await run(d);
  } finally {
    await d.close();
    await rm(dir, { recursive: true, force: true });
  }
}

const agentEventsOf = async (
  d: Awaited<ReturnType<typeof createDirijen>>,
  sessionId: string,
): Promise<AgentEvent[]> => {
  const items = await d.events.history({ sessionId, includeRuntime: false });
  return items.flatMap((item) => (item.stream === 'agent' ? [item.event] : []));
};

test('warm-up publishes its learned config and window on the bus', async () => {
  await withTelemetryRuntime(async (d) => {
    const created = await d.sessions.create({
      adapterId: 'telemetry-live',
      cwd: '/workspace',
      onNoAnswer: 'deny',
    });
    assert.equal(created.availableEfforts, undefined, 'a fresh session has not learned efforts yet');

    await d.sessions.prepare(created.id, { warmup: true });
    const prepared = await d.sessions.get(created.id);
    assert.deepEqual(prepared.availableEfforts, [
      { id: 'low', name: 'Low' },
      { id: 'high', name: 'High' },
    ]);
    assert.equal(prepared.usage?.contextWindow, 200_000);

    const published = await agentEventsOf(d, created.id);
    assert.ok(
      published.some((event) => event.type === 'config'),
      'config reached the bus',
    );
    assert.ok(
      published.some((event) => event.type === 'usage' && event.contextWindow === 200_000),
      'usage reached the bus',
    );
    assert.ok(prepared.lastSeq > 0, 'warm-up events stamp the session lastSeq');
  });
});

test('setModel publishes the live report and re-seeds the catalogue window', async () => {
  await withTelemetryRuntime(async (d) => {
    const session = await d.sessions.create({
      adapterId: 'telemetry-live',
      cwd: '/workspace',
      onNoAnswer: 'deny',
    });
    await d.sessions.prepare(session.id, { warmup: true });
    await d.sessions.prompt(session.id, 'one');
    assert.deepEqual((await d.sessions.get(session.id)).usage, {
      contextWindow: 200_000,
      contextTokens: 44_000,
    });

    const live = await d.sessions.setModel(session.id, 'm2');
    assert.deepEqual(live.usage, {
      contextTokens: 44_000,
      contextWindow: 1_000_000,
    });
    const afterLive = await agentEventsOf(d, session.id);
    assert.ok(
      afterLive.some((event) => event.type === 'usage' && event.contextWindow === 1_000_000),
      'the live switch window was published on the bus',
    );

    const seeded = await d.sessions.setModel(session.id, 'm3');
    assert.deepEqual(seeded.usage, {
      contextTokens: 44_000,
      contextWindow: 500_000,
    });
    const afterSeed = await agentEventsOf(d, session.id);
    assert.ok(
      afterSeed.some((event) => event.type === 'usage' && event.contextWindow === 500_000),
      'the catalogue window was seeded and published for the new model',
    );
    assert.equal(seeded.availableEfforts, undefined, 'the new model catalogue is unlearned');
  });
});
