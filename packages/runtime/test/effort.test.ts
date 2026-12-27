/**
 * The thinking/effort selection, end to end over the public API with a
 * synthetic long-lived adapter: learned from the thought config option,
 * selectable via `setEffort`, validated, carried by turns, create and fork,
 * and skipped — never failed — when the current model stops offering it.
 */

import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type {
  AgentEvent,
  AgentSession,
  Capabilities,
  ConfigOption,
  DirijenError,
  EffortLevel,
  QuotaWindow,
  RunOptions,
  SessionLaunch,
} from '@dirijen/protocol';
import { defineAdapter } from '@dirijen/protocol/adapter';
import { createDirijen } from '@dirijen/runtime';

interface Stats {
  sends: Array<{ prompt: string; effort: string | undefined }>;
  liveEfforts: string[];
  liveModels: string[];
  quotaReads: number;
  configs: Array<[string, string | boolean]>;
  launches: SessionLaunch[];
}

interface FakeOpts {
  caps?: Partial<Capabilities>;
  declared?: EffortLevel[];
  /** Config options emitted on each send, by 1-based send index. */
  configForSend?: (n: number) => ConfigOption[] | undefined;
  /** The live handle cannot apply an effort switch (reopen semantics cover it). */
  noLiveEffort?: boolean;
  /** The live handle can switch models (so invalidation, not reopen, is exercised). */
  setModel?: boolean;
  /** Live events the handle returns from setModel for a switched model. */
  modelEvents?: (model: string) => AgentEvent[] | undefined;
  /** A no-turn quota reading; absent means the adapter declares none. */
  quota?: QuotaWindow[];
}

const thought = (choices: string[], current: string): ConfigOption => ({
  id: 'thinkingLevel',
  name: 'Thinking level',
  category: 'thought',
  type: 'select',
  current,
  choices: choices.map((value) => ({ value, name: value.charAt(0).toUpperCase() + value.slice(1) })),
});

function effortAdapter(opts: FakeOpts = {}) {
  const stats: Stats = {
    sends: [],
    liveEfforts: [],
    liveModels: [],
    quotaReads: 0,
    configs: [],
    launches: [],
  };
  let nativeSeq = 0;

  const adapter = defineAdapter({
    id: 'effort-live',
    name: 'Effort Live Harness',
    auth: { allowed: ['none'], orchestratorConsumerOAuth: 'allowed', requiresUnmodifiedBinary: false },
    capabilities: {
      streaming: true,
      resume: true,
      fork: true,
      effort: true,
      config: true,
      ...opts.caps,
    },
    probe: async () => ({ installed: true, binary: 'effort-live', version: '1', auth: { state: 'unknown' } }),
    ...(opts.declared ? { effortLevels: () => opts.declared ?? [] } : {}),
    ...(opts.quota
      ? {
          quota: async () => {
            stats.quotaReads += 1;
            return opts.quota ?? [];
          },
        }
      : {}),
    async *run() {
      yield { type: 'turn.completed', stopReason: 'end_turn' };
    },
    async openSession(launch: SessionLaunch): Promise<AgentSession> {
      stats.launches.push(launch);
      nativeSeq += 1;
      const nativeId = launch.resume ?? `nat-${nativeSeq}`;
      const handle: AgentSession = {
        nativeId,
        async *send(turn: RunOptions): AsyncIterable<AgentEvent> {
          stats.sends.push({ prompt: turn.prompt, effort: turn.effort });
          const n = stats.sends.length;
          yield { type: 'session.started', sessionId: nativeId };
          yield { type: 'turn.started' };
          const config = opts.configForSend?.(n);
          if (config !== undefined) yield { type: 'config', options: config };
          yield { type: 'text.delta', text: `echo:${turn.prompt}` };
          yield { type: 'turn.completed', stopReason: 'end_turn' };
        },
        async setConfig(id, value) {
          stats.configs.push([id, value]);
        },
        async close() {},
      };
      if (!opts.noLiveEffort) {
        handle.setEffort = async (effort) => void stats.liveEfforts.push(effort);
      }
      if (opts.setModel) {
        handle.setModel = async (model) => {
          stats.liveModels.push(model);
          return opts.modelEvents?.(model);
        };
      }
      return handle;
    },
  });

  return { adapter, stats };
}

async function world(opts: FakeOpts = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-effort-'));
  const { adapter, stats } = effortAdapter(opts);
  const d = await createDirijen({ stateDir: join(dir, 'state'), adapters: [adapter] });
  return {
    d,
    stats,
    cwd: dir,
    async done() {
      await d.close();
      await rm(dir, { recursive: true, force: true });
    },
  };
}

const code = (expected: string) => (e: unknown) => (e as DirijenError).code === expected;

test('effort — learned from the thought option, selectable, and rides the next turn', async () => {
  const { d, stats, cwd, done } = await world({
    configForSend: () => [thought(['low', 'high'], 'low')],
  });
  try {
    const session = await d.sessions.create({ adapterId: 'effort-live', cwd, onNoAnswer: 'deny' });
    await d.sessions.prompt(session.id, 'one');

    const learned = await d.sessions.get(session.id);
    assert.deepEqual(learned.availableEfforts, [
      { id: 'low', name: 'Low' },
      { id: 'high', name: 'High' },
    ]);
    assert.equal(learned.activeEffort, 'low', 'the option current is the reported level');
    assert.equal(learned.effort, undefined);
    assert.equal(stats.sends[0]?.effort, undefined, 'no selection yet, no level sent');

    await assert.rejects(d.sessions.setEffort(session.id, 'extreme'), code('INVALID_STATE'));

    const changed = await d.sessions.setEffort(session.id, 'high');
    assert.equal(changed.effort, 'high');
    assert.equal(changed.activeEffort, undefined, 'the old report described the old setting');
    assert.deepEqual(stats.liveEfforts, ['high'], 'the live handle was switched');
    assert.equal(
      changed.configOptions?.find((o) => o.category === 'thought')?.current,
      'high',
      'the thought option stays in step with the selection',
    );

    const turn = await d.sessions.prompt(session.id, 'two');
    assert.equal(stats.sends[1]?.effort, 'high', 'the selection rides the turn');
    assert.equal(turn.effort, 'high');

    const cleared = await d.sessions.setEffort(session.id, null);
    assert.equal(cleared.effort, undefined, 'null returns to the harness default');
  } finally {
    await done();
  }
});

test('effort — refused when the adapter declares no effort capability', async () => {
  const { d, cwd, done } = await world({ caps: { effort: false } });
  try {
    await assert.rejects(
      d.sessions.create({ adapterId: 'effort-live', cwd, effort: 'high', onNoAnswer: 'deny' }),
      (e: unknown) => /thinking\/effort level/.test(String((e as DirijenError).message)),
    );
    const session = await d.sessions.create({ adapterId: 'effort-live', cwd, onNoAnswer: 'deny' });
    await assert.rejects(d.sessions.setEffort(session.id, 'high'), /thinking\/effort level/);
  } finally {
    await done();
  }
});

test('effort — a level the current model no longer offers is skipped, never failed', async () => {
  const { d, stats, cwd, done } = await world({
    // Turn 1 in the harness emits config on every send; from send 2 the model
    // (pretend-switched) only offers `low`.
    configForSend: (n) => [thought(n === 1 ? ['low', 'high'] : ['low'], n === 1 ? 'low' : 'low')],
  });
  try {
    const session = await d.sessions.create({ adapterId: 'effort-live', cwd, onNoAnswer: 'deny' });
    await d.sessions.prompt(session.id, 'one');
    await d.sessions.setEffort(session.id, 'high');

    await d.sessions.prompt(session.id, 'two');
    assert.equal(stats.sends[1]?.effort, 'high', 'still offered at turn 2 start');

    const third = await d.sessions.prompt(session.id, 'three');
    assert.equal(third.stopReason, 'end_turn', 'the turn still runs');
    assert.equal(stats.sends[2]?.effort, undefined, 'the stale level was not sent');
    assert.equal((await d.sessions.get(session.id)).effort, 'high', 'the selection itself survives');
  } finally {
    await done();
  }
});

test('effort — create validates against declared levels, and fork inherits the selection', async () => {
  const { d, stats, cwd, done } = await world({ declared: [{ id: 'low' }, { id: 'high' }] });
  try {
    await assert.rejects(
      d.sessions.create({ adapterId: 'effort-live', cwd, effort: 'extreme', onNoAnswer: 'deny' }),
      code('INVALID_STATE'),
    );
    const session = await d.sessions.create({
      adapterId: 'effort-live',
      cwd,
      effort: 'high',
      onNoAnswer: 'deny',
    });
    assert.equal(session.effort, 'high');

    await d.sessions.prompt(session.id, 'one');
    assert.equal(stats.launches[0]?.effort, 'high', 'the launch carries the selection');
    assert.equal(stats.sends[0]?.effort, 'high', 'and the turn rides it');

    const child = await d.sessions.fork(session.id);
    assert.equal(child.effort, 'high', 'fork inherits the parent selection');
  } finally {
    await done();
  }
});

test('effort — setting the thought config option generically moves the selection', async () => {
  const { d, stats, cwd, done } = await world({
    configForSend: () => [thought(['low', 'high'], 'low')],
  });
  try {
    const session = await d.sessions.create({ adapterId: 'effort-live', cwd, onNoAnswer: 'deny' });
    await d.sessions.prompt(session.id, 'one');

    const changed = await d.sessions.setConfig(session.id, 'thinkingLevel', 'high');
    assert.equal(changed.effort, 'high');
    assert.equal(changed.activeEffort, 'high');
    assert.deepEqual(stats.configs, [['thinkingLevel', 'high']]);

    await d.sessions.prompt(session.id, 'two');
    assert.equal(stats.sends[1]?.effort, 'high', 'the generic path and the turn agree');
  } finally {
    await done();
  }
});

test('effort — switching model invalidates the learned levels and re-applies the selection', async () => {
  const { d, stats, cwd, done } = await world({
    configForSend: () => [thought(['low', 'high'], 'low')],
    setModel: true,
  });
  try {
    const session = await d.sessions.create({ adapterId: 'effort-live', cwd, onNoAnswer: 'deny' });
    await d.sessions.prompt(session.id, 'one');
    await d.sessions.setEffort(session.id, 'high');
    assert.deepEqual(stats.liveEfforts, ['high']);
    assert.equal(
      (await d.sessions.get(session.id)).availableEfforts?.length,
      2,
      'levels learned under model A',
    );

    const switched = await d.sessions.setModel(session.id, 'other-model');
    assert.equal(
      switched.availableEfforts,
      undefined,
      'the previous model’s catalogue is reset to UNLEARNED, not learned-empty',
    );
    assert.equal(switched.activeEffort, undefined);
    assert.equal(switched.effort, 'high', 'the selection itself survives the switch');
    assert.deepEqual(stats.liveModels, ['other-model']);

    // The model switch reset the harness's thinking level with it: the turn
    // path must RE-apply the selection live instead of trusting the cached
    // handle entry (which the model sync alone would leave claiming 'high').
    await d.sessions.prompt(session.id, 'two');
    assert.deepEqual(stats.liveEfforts, ['high', 'high'], 'effort re-applied after the model switch');
    assert.equal(stats.sends[1]?.effort, 'high');
  } finally {
    await done();
  }
});

test('effort — a fresh session is unlearned, and a live model switch can deliver its new catalogue', async () => {
  const { d, stats, cwd, done } = await world({
    configForSend: () => [thought(['low', 'high'], 'low')],
    setModel: true,
    modelEvents: (model) =>
      model === 'other-model' ? [{ type: 'config', options: [thought(['low', 'high', 'max'], 'low')] }] : [],
  });
  try {
    const session = await d.sessions.create({ adapterId: 'effort-live', cwd, onNoAnswer: 'deny' });
    assert.equal(session.availableEfforts, undefined, 'fresh session is unlearned, not learned-empty');
    await d.sessions.prompt(session.id, 'one');
    assert.deepEqual((await d.sessions.get(session.id)).availableEfforts, [
      { id: 'low', name: 'Low' },
      { id: 'high', name: 'High' },
    ]);

    const switched = await d.sessions.setModel(session.id, 'other-model');
    assert.deepEqual(switched.availableEfforts, [
      { id: 'low', name: 'Low' },
      { id: 'high', name: 'High' },
      { id: 'max', name: 'Max' },
    ]);
    assert.equal(switched.activeEffort, 'low', 'the live config event set the current level');
    assert.deepEqual(stats.liveModels, ['other-model']);
  } finally {
    await done();
  }
});

test('effort — a per-turn level outside the known levels is refused before any turn starts', async () => {
  const { d, stats, cwd, done } = await world({
    configForSend: () => [thought(['low', 'high'], 'low')],
  });
  try {
    const session = await d.sessions.create({ adapterId: 'effort-live', cwd, onNoAnswer: 'deny' });
    await d.sessions.prompt(session.id, 'one');
    assert.equal(stats.sends.length, 1);

    await assert.rejects(d.sessions.prompt(session.id, 'two', { effort: 'extreme' }), code('INVALID_STATE'));
    assert.equal(stats.sends.length, 1, 'the bogus level never reached the harness');

    const turn = await d.sessions.prompt(session.id, 'three', { effort: 'low' });
    assert.equal(stats.sends[1]?.effort, 'low', 'a known per-turn level rides the turn');
    assert.equal(turn.effort, 'low');
  } finally {
    await done();
  }
});

test('quota — repeated no-turn reads within the TTL hit the adapter once', async () => {
  const windows: QuotaWindow[] = [{ status: 'allowed', limitType: 'short', usedPercent: 10 }];
  const { d, stats, done } = await world({ quota: windows });
  try {
    const [a, b] = await Promise.all([d.adapters.quota('effort-live'), d.adapters.quota('effort-live')]);
    assert.deepEqual(a, windows);
    assert.deepEqual(b, windows);
    assert.deepEqual(await d.adapters.quota('effort-live'), windows);
    assert.equal(stats.quotaReads, 1, 'concurrent and repeat reads share one adapter read');
  } finally {
    await done();
  }
});

test('effort — a config list without a thought option clears the learned levels', async () => {
  const { d, cwd, done } = await world({
    configForSend: (n) =>
      n === 1
        ? [thought(['low', 'high'], 'low')]
        : [{ id: 'verbose', name: 'Verbose', type: 'boolean' as const, current: false }],
  });
  try {
    const session = await d.sessions.create({ adapterId: 'effort-live', cwd, onNoAnswer: 'deny' });
    await d.sessions.prompt(session.id, 'one');
    assert.equal((await d.sessions.get(session.id)).availableEfforts?.length, 2);

    await d.sessions.prompt(session.id, 'two');
    const cleared = await d.sessions.get(session.id);
    assert.deepEqual(cleared.availableEfforts, [], 'replacement list: no thought option, no levels');
    assert.equal(cleared.activeEffort, undefined);
  } finally {
    await done();
  }
});

test('effort — setEffort(null) clears effort and reopens a live handle without reset-to-default semantics', async () => {
  const { d, stats, cwd, done } = await world({
    noLiveEffort: true,
    declared: [{ id: 'low' }, { id: 'high' }],
  });
  try {
    const session = await d.sessions.create({
      adapterId: 'effort-live',
      cwd,
      effort: 'high',
      onNoAnswer: 'deny',
    });
    await d.sessions.prompt(session.id, 'one');
    assert.equal(stats.launches.length, 1);

    const cleared = await d.sessions.setEffort(session.id, null);
    assert.equal(cleared.effort, undefined);

    await d.sessions.prompt(session.id, 'two');
    assert.equal(stats.launches.length, 2, 'handle reopened for default effort');
    assert.equal(stats.sends[1]?.effort, undefined);
  } finally {
    await done();
  }
});

test('quota — transient quota read errors are not cached for 30s and refresh invalidates cache', async () => {
  let calls = 0;
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-quota-retry-'));
  const adapter = defineAdapter({
    id: 'quota-retry',
    name: 'Quota Retry',
    auth: { allowed: ['none'], orchestratorConsumerOAuth: 'allowed', requiresUnmodifiedBinary: false },
    capabilities: { streaming: true },
    probe: async () => ({ installed: true, binary: 'quota-retry', version: '1', auth: { state: 'unknown' } }),
    quota: async () => {
      calls += 1;
      if (calls === 1) throw new Error('transient network error');
      return [{ status: 'allowed', limitType: 'five_hour', usedPercent: calls * 10 }];
    },
    async *run() {
      yield { type: 'turn.completed', stopReason: 'end_turn' };
    },
  });
  const d = await createDirijen({ stateDir: join(dir, 'state'), adapters: [adapter] });
  try {
    const first = await d.adapters.quota('quota-retry');
    assert.deepEqual(first, [], 'failed read degrades to empty');

    const second = await d.adapters.quota('quota-retry');
    assert.equal(calls, 2, 'failed read was not cached; immediate retry runs');
    assert.equal(second[0]?.usedPercent, 20);

    const third = await d.adapters.quota('quota-retry');
    assert.equal(calls, 2, 'successful read IS cached');
    assert.equal(third[0]?.usedPercent, 20);

    await d.adapters.refresh('quota-retry');
    const fourth = await d.adapters.quota('quota-retry');
    assert.equal(calls, 3, 'refresh invalidates quota cache');
    assert.equal(fourth[0]?.usedPercent, 30);
  } finally {
    await d.close();
    await rm(dir, { recursive: true, force: true });
  }
});
