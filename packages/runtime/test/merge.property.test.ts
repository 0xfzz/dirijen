/**
 * Partial-report merge invariants for the session reducer, quantified.
 *
 * `recordUsage` / `recordQuota` are module-private in `session/reducer.ts`, so
 * this drives them through the exported `createEventReducer` with inert fake
 * deps (the `usage`/`quota` handlers touch neither lifecycle nor models).
 * The oracle is the documented rule: merge defined fields only, later defined
 * values win, untouched session fields never move.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { QuotaWindow, Session, Usage } from '@dirijen/protocol';
import * as fc from 'fast-check';
import { createBus } from '../src/bus.ts';
import type { Lifecycle } from '../src/sessions/session/lifecycle.ts';
import type { ModelCatalog } from '../src/sessions/session/models.ts';
import { createEventReducer, type ReducerDeps } from '../src/sessions/session/reducer.ts';
import { fcParams } from './setup-fc.ts';

function freshSession(): Session {
  return {
    id: 'ses_property',
    adapterId: 'synthetic',
    parentSessionId: null,
    cwd: '/tmp',
    title: 'keep-me',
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
    generation: 1,
    preAuthorized: false,
    onNoAnswer: 'deny',
    preAuthorize: null,
  };
}

const inertDeps = (): ReducerDeps => {
  const lifecycle: Lifecycle = {
    require: () => {
      throw new Error('unused in merge properties');
    },
    touch: () => undefined,
    setState: () => undefined,
    settleState: () => undefined,
    recoverState: () => undefined,
  };
  const models: ModelCatalog = {
    list: async () => [],
    assertKnown: async () => undefined,
    learn: () => undefined,
    invalidate: () => undefined,
  };
  return { bus: createBus({ now: () => 0 }), lifecycle, models };
};

/** The merge oracle: fold defined fields of each report, in order. */
function mergeDefined<T extends object>(reports: readonly T[]): Partial<T> {
  const merged: Record<string, unknown> = {};
  for (const report of reports) {
    for (const [field, value] of Object.entries(report)) {
      if (value !== undefined) merged[field] = value;
    }
  }
  return merged as Partial<T>;
}

const usageArb: fc.Arbitrary<Usage> = fc.record(
  {
    inputTokens: fc.nat({ max: 100_000 }),
    outputTokens: fc.nat({ max: 100_000 }),
    cachedInputTokens: fc.nat({ max: 100_000 }),
    cacheWriteTokens: fc.nat({ max: 100_000 }),
    reasoningTokens: fc.nat({ max: 100_000 }),
    costUsd: fc.double({ min: 0, max: 1_000, noNaN: true }),
    contextTokens: fc.nat({ max: 1_000_000 }),
    contextWindow: fc.nat({ max: 1_000_000 }),
  },
  { requiredKeys: [] },
);

test('property: sequential partial usage reports merge defined fields and preserve the rest', async () => {
  await fc.assert(
    fc.property(usageArb, usageArb, (first, second) => {
      const reduce = createEventReducer(inertDeps());
      const session = freshSession();
      reduce(session, { type: 'usage', ...first });
      reduce(session, { type: 'usage', ...second });

      const expected = mergeDefined([first, second]);
      if (Object.keys(expected).length === 0) {
        assert.equal(session.usage, undefined, 'all-undefined reports establish no reading');
      } else {
        assert.deepEqual(session.usage, expected);
      }
      assert.equal(session.title, 'keep-me', 'untouched fields are preserved');
      assert.equal(session.state, 'idle');
    }),
    fcParams,
  );
});

const quotaWindowArb: fc.Arbitrary<QuotaWindow> = fc.record(
  {
    status: fc.constantFrom<QuotaWindow['status']>('allowed', 'warning', 'rejected'),
    limitType: fc.string(),
    windowSeconds: fc.nat({ max: 2_000_000_000 }),
    usedPercent: fc.double({ min: 0, max: 100, noNaN: true }),
    resetsAt: fc.nat({ max: 2_000_000_000 }),
    disabled: fc.boolean(),
  },
  { requiredKeys: ['status'] },
);

test('property: sequential quota reports for one window merge defined fields into a single window', async () => {
  await fc.assert(
    fc.property(
      fc.record({
        limitType: fc.option(fc.string(), { nil: undefined }),
        windowSeconds: fc.option(fc.nat({ max: 100_000 }), { nil: undefined }),
      }),
      quotaWindowArb,
      // Second window shares the generated identity via the record below.
      fc.record(
        {
          usedPercent: fc.double({ min: 0, max: 100, noNaN: true }),
          resetsAt: fc.nat({ max: 2_000_000_000 }),
          disabled: fc.boolean(),
          status: fc.constantFrom<QuotaWindow['status']>('allowed', 'warning', 'rejected'),
        },
        { requiredKeys: ['status'] },
      ),
      (identity, first, secondFields) => {
        const session = freshSession();
        const reduce = createEventReducer(inertDeps());
        const { limitType: _firstLimitType, windowSeconds: _firstWindowSeconds, ...firstFields } = first;
        const identityFields = {
          ...(identity.limitType !== undefined ? { limitType: identity.limitType } : {}),
          ...(identity.windowSeconds !== undefined ? { windowSeconds: identity.windowSeconds } : {}),
        };
        const firstWindow: QuotaWindow = { ...firstFields, ...identityFields };
        const secondWindow: QuotaWindow = { ...secondFields, ...identityFields };
        reduce(session, { type: 'quota', ...firstWindow });
        reduce(session, { type: 'quota', ...secondWindow });

        assert.equal(session.quota?.length, 1, 'same window identity folds into one window');
        assert.deepEqual(session.quota?.[0], mergeDefined([firstWindow, secondWindow]) as QuotaWindow);
        assert.equal(session.title, 'keep-me');
      },
    ),
    fcParams,
  );
});

test('property: quota reports for distinct windows append in arrival order', async () => {
  await fc.assert(
    fc.property(fc.string(), quotaWindowArb, quotaWindowArb, (base, first, second) => {
      const session = freshSession();
      const reduce = createEventReducer(inertDeps());
      const firstWindow: QuotaWindow = { ...first, limitType: `${base}-a` };
      const secondWindow: QuotaWindow = { ...second, limitType: `${base}-b` };
      reduce(session, { type: 'quota', ...firstWindow });
      reduce(session, { type: 'quota', ...secondWindow });

      assert.equal(session.quota?.length, 2);
      assert.deepEqual(session.quota?.[0], mergeDefined([firstWindow]) as QuotaWindow);
      assert.deepEqual(session.quota?.[1], mergeDefined([secondWindow]) as QuotaWindow);
    }),
    fcParams,
  );
});
