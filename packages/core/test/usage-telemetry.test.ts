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
import { test } from 'node:test';
import type { Session } from '../src/contract/api.ts';
import type { AgentEvent } from '../src/contract/events.ts';
import type { Bus } from '../src/core/bus.ts';
import type { Lifecycle } from '../src/core/session/lifecycle.ts';
import type { ModelCatalog } from '../src/core/session/models.ts';
import { createEventReducer } from '../src/core/session/reducer.ts';

/** The smallest session the reducer's telemetry handlers touch. */
function session(usage?: Session['usage']): Session {
  return {
    id: 'ses_telemetry',
    adapterId: 'test',
    cwd: '/workspace',
    state: 'idle',
    ...(usage === undefined ? {} : { usage }),
  } as Session;
}

function reducer(onTouch?: (s: Session) => void) {
  const lifecycle = { touch: (s: Session) => onTouch?.(s) } as unknown as Lifecycle;
  return createEventReducer({
    bus: {} as Bus,
    lifecycle,
    models: {} as ModelCatalog,
  });
}

const usageEvent = (usage: Record<string, unknown>): AgentEvent =>
  ({ type: 'usage', ...usage }) as unknown as AgentEvent;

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

  fold(s, { type: 'compaction', status: 'started' } as AgentEvent);
  assert.equal(s.usage?.contextTokens, 64_000, 'starting a compaction changes no figure');

  fold(s, {
    type: 'compaction',
    status: 'completed',
    tokensBefore: 64_000,
    tokensAfter: 18_500,
  } as AgentEvent);
  assert.deepEqual(s.usage, { contextTokens: 18_500, contextWindow: 200_000 });
});

test('a completed compaction without counts clears the stale reading, keeps the window', () => {
  const fold = reducer();
  const s = session({ contextTokens: 64_000, contextWindow: 200_000, outputTokens: 9 });
  fold(s, { type: 'compaction', status: 'completed' } as AgentEvent);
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
  const quota = (window: Record<string, unknown>): AgentEvent =>
    ({ type: 'quota', status: 'allowed', ...window }) as unknown as AgentEvent;

  fold(s, quota({ limitType: 'short', windowSeconds: 18_000, usedPercent: 40, resetsAt: 1_000_000 }));
  fold(s, quota({ limitType: 'weekly', windowSeconds: 604_800, usedPercent: 32, resetsAt: 2_000_000 }));
  // A partial report for the short window updates only what it carries.
  fold(s, quota({ limitType: 'short', windowSeconds: 18_000, usedPercent: 55 }));

  assert.deepEqual(s.quota, [
    { status: 'allowed', limitType: 'short', windowSeconds: 18_000, usedPercent: 55, resetsAt: 1_000_000 },
    { status: 'allowed', limitType: 'weekly', windowSeconds: 604_800, usedPercent: 32, resetsAt: 2_000_000 },
  ]);
});

test('window identity is composite: same duration under another label is another window', () => {
  const fold = reducer();
  const s = session();
  const quota = (window: Record<string, unknown>): AgentEvent =>
    ({ type: 'quota', status: 'allowed', ...window }) as unknown as AgentEvent;

  fold(s, quota({ limitType: 'group-a', windowSeconds: 604_800, usedPercent: 10 }));
  fold(s, quota({ limitType: 'group-b', windowSeconds: 604_800, usedPercent: 90 }));

  assert.equal(s.quota?.length, 2, 'two groups may each carry a weekly window');
  assert.deepEqual(
    s.quota?.map((w) => w.usedPercent),
    [10, 90],
  );
});

test('a not-in-effect window folds in without a percent, and re-enables when measured again', () => {
  const fold = reducer();
  const s = session();
  const quota = (window: Record<string, unknown>): AgentEvent =>
    ({ type: 'quota', status: 'allowed', ...window }) as unknown as AgentEvent;

  fold(s, quota({ limitType: 'short', windowSeconds: 18_000, usedPercent: 40 }));
  // The window stops applying: the report carries the fact and no percent.
  fold(s, quota({ limitType: 'short', windowSeconds: 18_000, disabled: true }));
  assert.deepEqual(s.quota, [
    { status: 'allowed', limitType: 'short', windowSeconds: 18_000, usedPercent: 40, disabled: true },
  ]);

  // It applies again with a fresh measurement: the flag clears, the percent moves.
  fold(s, quota({ limitType: 'short', windowSeconds: 18_000, disabled: false, usedPercent: 5 }));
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
  } as AgentEvent);
  // A malformed/partial runtime report with no status must not wipe it to undefined.
  fold(s, {
    type: 'quota',
    limitType: 'short',
    windowSeconds: 18_000,
    usedPercent: 95,
  } as unknown as AgentEvent);

  assert.deepEqual(s.quota, [
    { status: 'warning', limitType: 'short', windowSeconds: 18_000, usedPercent: 95 },
  ]);
});

test('folding a quota report never edits the array a subscriber already holds', () => {
  const fold = reducer();
  const s = session();

  fold(s, { type: 'quota', status: 'allowed', limitType: 'short', usedPercent: 10 } as AgentEvent);
  const handedOut = s.quota;
  fold(s, { type: 'quota', status: 'allowed', limitType: 'short', usedPercent: 20 } as AgentEvent);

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
  } as AgentEvent);

  assert.deepEqual(s.usage, { contextTokens: 100, contextWindow: 50_000, inputTokens: 7, outputTokens: 3 });
  assert.equal(touched.length, 1, 'the final reading is written through to the store');
});
