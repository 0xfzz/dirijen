import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as fc from 'fast-check';
import {
  addSpend,
  type MeteredEvent,
  meterEvent,
  NO_SPEND,
  newSessionMeter,
  type SessionMeter,
  type Spend,
} from '../src/budget/accounting.ts';
import { effectiveLimit, parseBudgetFlag, patchSettings } from '../src/budget/limits.ts';
import { UNVERIFIED_USAGE_PROFILE, type UsageProfile } from '../src/budget/profiles.ts';
import { decodeSessionMeter } from '../src/budget/records.ts';
import { fcParams } from './setup-fc.ts';

const amount = fc.integer({ min: 0, max: 10_000 });
const usage = fc.record(
  {
    inputTokens: amount,
    outputTokens: amount,
    cachedInputTokens: amount,
    cacheWriteTokens: amount,
    reasoningTokens: amount,
    costUsd: amount.map((cents) => cents / 100),
  },
  { requiredKeys: [] },
);

/** Ordered events of one session, as the runtime stamps them. */
const session = fc
  .array(
    fc.record({
      turnKey: fc.constantFrom('', 'turn_1', 'turn_2', 'turn_3'),
      turnEnd: fc.boolean(),
      usage: fc.option(usage, { nil: undefined }),
    }),
    { maxLength: 12 },
  )
  .map((events) =>
    events.map((event, index): MeteredEvent => ({ ...event, seq: index + 1, at: 100 + index })),
  );

const COMPLETE_PROFILE: UsageProfile = { ...UNVERIFIED_USAGE_PROFILE, verified: true };
const SAMPLE_PROFILES: Readonly<Record<string, UsageProfile>> = {
  'per-turn-complete': COMPLETE_PROFILE,
  'cache-included-no-cost': { ...COMPLETE_PROFILE, reportsCost: false, cacheInInput: true },
  'session-total-reasoning': {
    ...COMPLETE_PROFILE,
    missesTokens: true,
    costReport: 'session-total',
    reasoningSeparate: true,
  },
  'session-total-no-cost': { ...COMPLETE_PROFILE, reportsCost: false, costReport: 'session-total' },
  'unverified-session-total': { ...UNVERIFIED_USAGE_PROFILE, costReport: 'session-total' },
};

const profile = fc.constantFrom<UsageProfile>(...Object.values(SAMPLE_PROFILES), UNVERIFIED_USAGE_PROFILE);

interface Run {
  meter: SessionMeter;
  total: Spend;
}

/** Deliver events through a persisted meter, checking the total never shrinks. */
function deliver(run: Run, events: readonly MeteredEvent[], rules: UsageProfile): Run {
  for (const event of events) {
    const applied = meterEvent(run.meter, event, rules);
    if (applied === null) continue;
    const next = addSpend(run.total, applied.spend);
    assert.ok(next.tokens >= run.total.tokens && next.costMicros >= run.total.costMicros);
    assert.ok(next.tokenTurns.missed >= run.total.tokenTurns.missed);
    const stored = decodeSessionMeter(JSON.stringify(applied.meter), 'ses');
    assert.ok(stored !== null);
    run.meter = stored;
    run.total = next;
  }
  return run;
}

const fresh = (since = 0): Run => ({ meter: newSessionMeter(since), total: NO_SPEND });

test('accounting is idempotent per event under replays and restarts, and never goes down', async () => {
  await fc.assert(
    fc.property(session, profile, fc.array(fc.nat(12), { maxLength: 6 }), (events, rules, replays) => {
      const once = deliver(fresh(), events, rules).total;
      const replayed = fresh();
      let seen = 0;
      // Each step re-reads retained history from the start, then goes a little further.
      for (const extra of replays) {
        seen = Math.min(events.length, Math.max(seen, extra));
        deliver(replayed, events.slice(0, seen), rules);
      }
      deliver(replayed, events, rules);
      deliver(replayed, events, rules);
      assert.deepEqual(replayed.total, once);
    }),
    fcParams,
  );
});

test('a turn counts the larger of its request reports and its turn total, never both', async () => {
  const requests = fc.array(fc.record({ inputTokens: amount, outputTokens: amount }), { maxLength: 6 });
  await fc.assert(
    fc.property(requests, fc.constantFrom('sum', 'repeat-last', 'absent'), (steps, ending) => {
      const added = steps.reduce((sum, step) => sum + step.inputTokens + step.outputTokens, 0);
      const last = steps.at(-1);
      const final =
        ending === 'absent' || last === undefined
          ? undefined
          : ending === 'repeat-last'
            ? last
            : {
                inputTokens: steps.reduce((sum, step) => sum + step.inputTokens, 0),
                outputTokens: steps.reduce((sum, step) => sum + step.outputTokens, 0),
              };
      const events: MeteredEvent[] = [
        ...steps.map((step) => ({ turnKey: 'turn_1', turnEnd: false, usage: step })),
        { turnKey: 'turn_1', turnEnd: true, usage: final },
      ].map((event, index) => ({ ...event, seq: index + 1, at: index + 1 }));
      const { total } = deliver(fresh(), events, UNVERIFIED_USAGE_PROFILE);
      assert.equal(total.tokens, added);
      assert.deepEqual(total.tokenTurns, steps.length > 0 ? { read: 1, missed: 0 } : { read: 0, missed: 1 });
    }),
    fcParams,
  );
});

test('running session totals are counted as their increments', async () => {
  const rules: UsageProfile = { ...UNVERIFIED_USAGE_PROFILE, costReport: 'session-total' };
  const increments = fc.array(fc.integer({ min: 0, max: 1_000 }), { minLength: 1, maxLength: 8 });
  await fc.assert(
    fc.property(increments, (cents) => {
      let running = 0;
      const events = cents.map((step, index): MeteredEvent => {
        running += step;
        return {
          seq: index + 1,
          at: index + 1,
          turnKey: `turn_${index}`,
          turnEnd: index % 2 === 1,
          usage: { costUsd: running / 100 },
        };
      });
      assert.equal(deliver(fresh(), events, rules).total.costMicros, running * 10_000);
    }),
    fcParams,
  );
});

test('a run total is the sum of its sessions in any delivery order', async () => {
  const sessions = fc.array(fc.tuple(session, profile), { minLength: 1, maxLength: 4 });
  await fc.assert(
    fc.property(sessions, (all) => {
      const each = all.map(([events, rules]) => deliver(fresh(), events, rules).total);
      const forward = each.reduce(addSpend, NO_SPEND);
      const backward = [...each].reverse().reduce(addSpend, NO_SPEND);
      assert.deepEqual(forward, backward);
      assert.equal(
        forward.tokens,
        each.reduce((sum, spend) => sum + spend.tokens, 0),
      );
    }),
    fcParams,
  );
});

test('spend from before a session joined the run is not counted', async () => {
  await fc.assert(
    fc.property(session, profile, (events, rules) => {
      const { total } = deliver(fresh(100 + events.length), events, rules);
      assert.deepEqual(total, NO_SPEND);
    }),
    fcParams,
  );
});

test('adapter profiles decide whether cached tokens are added', () => {
  const report = { inputTokens: 100, outputTokens: 10, cachedInputTokens: 90, reasoningTokens: 5 };
  const count = (id: string): number => {
    const rules = SAMPLE_PROFILES[id] ?? UNVERIFIED_USAGE_PROFILE;
    const event = { seq: 1, at: 1, turnKey: 'turn_1', turnEnd: true, usage: report };
    return deliver(fresh(), [event], rules).total.tokens;
  };
  assert.equal(count('cache-included-no-cost'), 110);
  assert.equal(count('per-turn-complete'), 200);
  assert.equal(count('session-total-reasoning'), 205);
});

test('budget flags parse exactly or stop startup, and a run setting wins over the host default', async () => {
  await fc.assert(
    fc.property(fc.integer({ min: 1, max: 1_000_000_000 }), (tokens) => {
      assert.equal(parseBudgetFlag('tokens', String(tokens)), tokens);
      assert.equal(effectiveLimit('tokens', {}, { tokens }), tokens);
      assert.equal(effectiveLimit('tokens', { tokens: 'off' }, { tokens }), null);
      assert.deepEqual(patchSettings({ tokens }, { tokens: null }), {});
      assert.deepEqual(patchSettings({ tokens }, {}), { tokens });
    }),
    fcParams,
  );
  assert.equal(parseBudgetFlag('costUsd', '2.50'), 2.5);
  assert.equal(parseBudgetFlag('costUsd', 'off'), 'off');
  for (const text of ['', '0', '-1', '1e6', '1,000', '10k', 'Infinity']) {
    assert.throws(() => parseBudgetFlag('tokens', text), /--run-token-budget/);
  }
});
