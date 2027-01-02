/**
 * Ask ids are core's own (ch. 9 §9.2: the dedupe key AND the answer key).
 *
 * A harness numbers its asks however it likes, so two sessions can both say
 * `ask-1`, and one session can say it twice. None of that may merge two asks.
 */

import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createCtx } from '@dirijen/platform';
import type { AttentionOutcome, AttentionRequest, PendingAttention } from '@dirijen/protocol';
import * as fc from 'fast-check';
import { createAttentionRouter, syncPendingAttention } from '../src/attention.ts';
import { createBus } from '../src/bus.ts';
import { createPolicy } from '../src/policy.ts';
import { createStore } from '../src/store.ts';
import { session } from './session-fixture.ts';
import { fcParams } from './setup-fc.ts';

const ALWAYS: AttentionOutcome = { type: 'selected', optionId: 'always' };
const DENY: AttentionOutcome = { type: 'selected', optionId: 'deny' };
const WAIT = { interactive: true, onNoAnswer: 'deny' } as const;

/** One "process" over the state in `dir`, with three idle sessions in it. */
async function boot(dir: string) {
  const ctx = createCtx({ quiet: true });
  const store = createStore(ctx, { dir });
  await store.load();
  for (const id of ['ses_a', 'ses_b', 'ses_c']) store.putSession(session(id, 0, id));
  const bus = createBus();
  const router = createAttentionRouter({ ctx, store, bus, policy: createPolicy() });
  /** Raise the ask a harness numbered `harnessId`. */
  const raise = (sessionId: string, harnessId?: string): AttentionRequest =>
    router.raise({
      sessionId,
      generation: 1,
      adapterId: 'synthetic',
      parentSessionId: null,
      draft: {
        ...(harnessId === undefined ? {} : { id: harnessId }),
        kind: 'permission',
        title: `Allow in ${sessionId}?`,
        options: [
          { id: 'always', label: 'Always allow', kind: 'allow_always' },
          { id: 'deny', label: 'Deny', kind: 'reject_once' },
        ],
        canDefer: false,
      },
    });
  const close = async (): Promise<void> => {
    router.expireAllPending('test over');
    bus.close();
    await store.close();
  };
  return { router, store, raise, close };
}

type Process = Awaited<ReturnType<typeof boot>>;

async function withRouter(
  body: (process: Process & { restart: () => Promise<Process> }) => Promise<void> | void,
): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-ask-ids-'));
  let current = await boot(dir);
  const restart = async (): Promise<Process> => {
    await current.close();
    current = await boot(dir);
    return current;
  };
  try {
    await body({ ...current, restart });
  } finally {
    await current.close();
    await rm(dir, { recursive: true, force: true });
  }
}

test('two sessions whose harnesses both say ask-1 are two asks', () =>
  withRouter(async ({ router, raise }) => {
    const a = raise('ses_a', 'ask-1');
    const b = raise('ses_b', 'ask-1');

    assert.notEqual(a.id, b.id);
    assert.deepEqual(
      router.pending().map((request) => request.sessionId),
      ['ses_a', 'ses_b'],
    );
    assert.deepEqual(router.pending('ses_a'), [a]);
  }));

test('a decision for one session, "always allow" included, never reaches another', () =>
  withRouter(async ({ router, raise }) => {
    const a = raise('ses_a', 'ask-1');
    const waitingA = router.awaitAnswer(a.id, { ...WAIT, timeoutMs: 40 });
    const b = raise('ses_b', 'ask-1');
    const waitingB = router.awaitAnswer(b.id, WAIT);

    assert.equal(router.answer('ses_b', b.id, 1, ALWAYS), 'accepted');

    assert.deepEqual(await waitingB, ALWAYS);
    assert.deepEqual(await waitingA, DENY, 'A timed out on its own ask');
    assert.equal(router.get(a.id)?.answeredBy, 'timeout');
  }));

test('cancelling one session leaves the other session asking', () =>
  withRouter(async ({ router, raise }) => {
    const a = raise('ses_a', 'ask-1');
    const b = raise('ses_b', 'ask-1');

    router.release(a.id);

    assert.equal(router.get(a.id)?.phase, 'answered');
    assert.equal(router.get(b.id)?.phase, 'pending');
  }));

test('a late answer to an earlier ask cannot authorise a reused harness id', () =>
  withRouter(async ({ router, raise }) => {
    const first = raise('ses_a', 'ask-1');
    assert.equal(router.answer('ses_a', first.id, 1, DENY), 'accepted');
    const second = raise('ses_a', 'ask-1');

    assert.equal(router.answer('ses_a', first.id, 1, ALWAYS), 'already_answered');
    assert.equal(router.get(second.id)?.phase, 'pending');
    assert.deepEqual(router.get(first.id)?.outcome, DENY);
  }));

test('a harness id reused after a restart keeps the earlier decision', () =>
  withRouter(async ({ router, raise, restart }) => {
    const before = raise('ses_a', 'ask-1');
    router.answer('ses_a', before.id, 1, DENY);

    const next = await restart();
    const after = next.raise('ses_a', 'ask-1');

    assert.notEqual(after.id, before.id);
    assert.deepEqual(next.router.get(before.id)?.outcome, DENY);
    assert.equal(next.router.get(after.id)?.phase, 'pending');
  }));

test('an ask persisted under a harness id stays answerable and is never reissued', () =>
  withRouter(async ({ router, store, raise }) => {
    const legacy: AttentionRequest = {
      id: 'ask-1',
      sessionId: 'ses_a',
      generation: 1,
      kind: 'permission',
      title: 'Persisted before the upgrade',
      canDefer: false,
      createdAt: 1,
    };
    store.putRequest({ request: legacy, phase: 'pending' });

    const fresh = raise('ses_b', 'ask-1');

    assert.notEqual(fresh.id, legacy.id);
    assert.equal(router.answer('ses_a', 'ask-1', 1, DENY), 'accepted');
    assert.equal(router.get(fresh.id)?.phase, 'pending');
  }));

test('a session drops a badge whose persisted record another session overwrote', () => {
  const mine = { ...session('a', 0, 'ses_a'), pendingAttention: ['ask-1'] };
  const theirs = { phase: 'pending', request: { sessionId: 'ses_b' } } as PendingAttention;

  assert.deepEqual(
    syncPendingAttention(mine, () => theirs),
    [],
  );
});

test('property: ids are unique and every answer lands on exactly its own ask', async () => {
  const asks = fc.array(
    fc.record({
      sessionId: fc.constantFrom('ses_a', 'ses_b', 'ses_c'),
      harnessId: fc.option(fc.constantFrom('ask-1', 'ask-2', 'att_1'), { nil: undefined }),
      allow: fc.boolean(),
    }),
    { minLength: 1, maxLength: 8 },
  );

  await fc.assert(
    fc.asyncProperty(asks, (plan) =>
      withRouter(async ({ router, raise }) => {
        const raised = plan.map(({ sessionId, harnessId, allow }) => {
          const request = raise(sessionId, harnessId);
          const waiting = router.awaitAnswer(request.id, WAIT);
          return { request, waiting, outcome: allow ? ALWAYS : DENY };
        });
        assert.equal(new Set(raised.map(({ request }) => request.id)).size, plan.length);

        for (const { request, outcome } of raised.toReversed()) {
          assert.equal(router.answer(request.sessionId, request.id, 1, outcome), 'accepted');
        }
        for (const { waiting, outcome } of raised) assert.deepEqual(await waiting, outcome);
      }),
    ),
    { ...fcParams, numRuns: Math.min(fcParams.numRuns, 100) },
  );
});
