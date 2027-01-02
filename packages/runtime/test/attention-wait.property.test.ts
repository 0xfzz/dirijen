/**
 * How long an attention ask waits: the pure rule, and the turn that applies it.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import * as fc from 'fast-check';
import {
  attentionExpiry,
  attentionTimeout,
  MAX_ATTENTION_TIMEOUT_MS,
  planAttentionWait,
} from '../src/attention/deadline.ts';
import { createHarness, waitFor } from './helpers.ts';
import { fcParams } from './setup-fc.ts';

const timeout = fc.option(fc.oneof(fc.double(), fc.integer(), fc.constantFrom(0, -0, 1, 2 ** 40)), {
  nil: undefined,
});

test('a resolved timeout is absent or a timer-safe positive integer, and stable', async () => {
  await fc.assert(
    fc.property(timeout, (raw) => {
      const resolved = attentionTimeout(raw);
      if (resolved === undefined) return;
      assert.ok(Number.isInteger(resolved) && resolved > 0 && resolved <= MAX_ATTENTION_TIMEOUT_MS);
      assert.equal(attentionTimeout(resolved), resolved);
    }),
    fcParams,
  );
});

test('a non-interactive ask is never waited on without a deadline', async () => {
  await fc.assert(
    fc.property(fc.boolean(), timeout, (interactive, raw) => {
      const plan = planAttentionWait(interactive, raw);
      if (plan.kind === 'immediate') assert.ok(!interactive && attentionTimeout(raw) === undefined);
      else assert.ok(interactive || plan.timeoutMs !== undefined);
    }),
    fcParams,
  );
});

test('the stamped expiry is never later than the harness deadline, and turn-ending adds none', async () => {
  await fc.assert(
    fc.property(
      fc.nat(),
      fc.constantFrom('blocking' as const, 'turn-ending' as const, undefined),
      timeout,
      fc.option(fc.nat(), { nil: undefined }),
      (createdAt, behaviour, timeoutMs, declared) => {
        const expiry = attentionExpiry({ createdAt, behaviour, timeoutMs, declared });
        const bound = behaviour === 'turn-ending' ? undefined : attentionTimeout(timeoutMs);
        const deadlines = [declared, bound === undefined ? undefined : createdAt + bound].filter(
          (value) => value !== undefined,
        );
        assert.equal(expiry, deadlines.length === 0 ? undefined : Math.min(...deadlines));
      },
    ),
    fcParams,
  );
});

test('an interactive ask without a timeout stays pending, undated, until the turn is interrupted', async () => {
  const h = await createHarness({ perm: true, interactive: true });
  try {
    const session = h.sessions.create({ adapterId: 'fake', cwd: h.dir, onNoAnswer: 'deny' });
    const turn = h.sessions.prompt(session.id, 'go');
    await waitFor(() => h.router.pending(session.id).length > 0);
    await new Promise((resolve) => setTimeout(resolve, 100));
    const [request] = h.router.pending(session.id);
    assert.ok(request);
    assert.equal(request.expiresAt, undefined);
    assert.equal(h.sessions.get(session.id).state, 'blocked');
    await h.sessions.interrupt(session.id);
    await turn;
    assert.deepEqual(h.router.get(request.id)?.outcome, { type: 'cancelled' });
  } finally {
    await h.dispose();
  }
});

test('a timed ask carries its deadline and is denied when it passes', async () => {
  const h = await createHarness({ perm: true, interactive: true });
  try {
    const session = h.sessions.create({ adapterId: 'fake', cwd: h.dir, onNoAnswer: 'deny' });
    const turn = h.sessions.prompt(session.id, 'go', { timeoutMs: 200 });
    await waitFor(() => h.router.pending(session.id).length > 0);
    const [request] = h.router.pending(session.id);
    assert.equal(request?.expiresAt, (request?.createdAt ?? 0) + 200);
    await turn;
    assert.equal(h.router.get(request?.id ?? '')?.answeredBy, 'timeout');
  } finally {
    await h.dispose();
  }
});

test('a non-interactive turn with a zero timeout is denied at once instead of hanging', async () => {
  const h = await createHarness({ perm: true });
  try {
    const session = h.sessions.create({ adapterId: 'fake', cwd: h.dir, onNoAnswer: 'deny' });
    const turn = await h.sessions.prompt(session.id, 'go', { interactive: false, timeoutMs: 0 });
    assert.notEqual(turn.stopReason, null);
    assert.deepEqual(h.router.pending(session.id), []);
  } finally {
    await h.dispose();
  }
});
