/**
 * Attention routing — the part that decides whether this is a real orchestrator
 * or a demo (ch. 9 §9.5). Every numbered check maps to C11–C18.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { validateSpec } from '../src/adapters/common.ts';
import { AdapterInvalidError } from '../src/core/errors.ts';
import { transition } from '../src/core/fsm.ts';
import { allowGitPolicy, createHarness, waitFor } from './helpers.ts';

test('C2/C3/C16 — a human answer settles a blocked turn, and cancelled ≠ rejected', async () => {
  const h = await createHarness({ perm: true, interactive: true });
  try {
    const session = h.sessions.create({ adapterId: 'fake', cwd: h.dir, onNoAnswer: 'deny' });

    const turnPromise = h.sessions.prompt(session.id, 'do the thing', { interactive: true });
    await waitFor(() => h.router.pending(session.id).length > 0, { label: 'attention raised' });

    assert.equal(h.sessions.get(session.id).state, 'blocked', 'blocked is a real state');

    const [request] = h.router.pending(session.id);
    assert.ok(request);
    assert.equal(request.kind, 'permission');
    assert.deepEqual(
      request.options?.map((o) => o.kind),
      ['allow_once', 'reject_once'],
      "ACP's option vocabulary, preserved verbatim",
    );

    const acceptance = h.router.answer(session.id, request.id, request.generation, {
      type: 'selected',
      optionId: 'yes',
    });
    assert.equal(acceptance, 'accepted');

    await turnPromise;
    assert.equal(h.sessions.get(session.id).state, 'done');

    // One attention block in the thread, carrying the outcome.
    const attentionBlocks = h.sessions
      .messages(session.id)
      .flatMap((m) => m.blocks)
      .filter((b) => b.type === 'attention');
    assert.equal(attentionBlocks.length, 1);
    assert.deepEqual(attentionBlocks[0]?.outcome, { type: 'selected', optionId: 'yes' });
  } finally {
    await h.dispose();
  }
});

test('C16 — `cancelled` is recorded distinctly from `rejected`', async () => {
  for (const outcome of [{ type: 'cancelled' as const }, { type: 'rejected' as const }]) {
    const h = await createHarness({ perm: true, interactive: true });
    try {
      const session = h.sessions.create({ adapterId: 'fake', cwd: h.dir });
      const turn = h.sessions.prompt(session.id, 'go', { interactive: true });
      await waitFor(() => h.router.pending(session.id).length > 0);
      const [request] = h.router.pending(session.id);
      h.router.answer(session.id, request!.id, request!.generation, outcome);
      await turn;

      const recorded = h.router.get(request!.id);
      assert.deepEqual(recorded?.outcome, outcome);
      assert.equal(recorded?.phase, 'answered');
    } finally {
      await h.dispose();
    }
  }
});

test('C13 — answering twice yields already_answered and the first outcome wins', async () => {
  const h = await createHarness({ perm: true, interactive: true });
  try {
    const session = h.sessions.create({ adapterId: 'fake', cwd: h.dir });
    const turn = h.sessions.prompt(session.id, 'go', { interactive: true });
    await waitFor(() => h.router.pending(session.id).length > 0);
    const [request] = h.router.pending(session.id);

    const first = h.router.answer(session.id, request!.id, request!.generation, {
      type: 'selected',
      optionId: 'yes',
    });
    const second = h.router.answer(session.id, request!.id, request!.generation, {
      type: 'selected',
      optionId: 'no',
    });

    assert.equal(first, 'accepted');
    assert.equal(second, 'already_answered');
    assert.deepEqual(h.router.get(request!.id)?.outcome, { type: 'selected', optionId: 'yes' });

    await turn;
  } finally {
    await h.dispose();
  }
});

test('C14 — a stale generation is rejected and changes nothing', async () => {
  const h = await createHarness({ perm: true, interactive: true });
  try {
    const session = h.sessions.create({ adapterId: 'fake', cwd: h.dir });
    const turn = h.sessions.prompt(session.id, 'go', { interactive: true });
    await waitFor(() => h.router.pending(session.id).length > 0);
    const [request] = h.router.pending(session.id);

    const stale = h.router.answer(session.id, request!.id, request!.generation + 99, {
      type: 'selected',
      optionId: 'yes',
    });
    assert.equal(stale, 'stale_generation');
    assert.equal(h.router.get(request!.id)?.phase, 'pending', 'nothing was applied');

    h.router.answer(session.id, request!.id, request!.generation, { type: 'cancelled' });
    await turn;
  } finally {
    await h.dispose();
  }
});

test('C15 — an agent can never answer its own request', async () => {
  const h = await createHarness({ perm: true, interactive: true });
  try {
    const session = h.sessions.create({ adapterId: 'fake', cwd: h.dir });
    const turn = h.sessions.prompt(session.id, 'go', { interactive: true });
    await waitFor(() => h.router.pending(session.id).length > 0);
    const [request] = h.router.pending(session.id);

    const selfAnswer = h.router.answer(
      session.id,
      request!.id,
      request!.generation,
      { type: 'selected', optionId: 'yes' },
      `session:${session.id}`,
    );
    assert.equal(selfAnswer, 'not_permitted');
    assert.equal(h.router.get(request!.id)?.phase, 'pending');

    h.router.answer(session.id, request!.id, request!.generation, { type: 'cancelled' });
    await turn;
  } finally {
    await h.dispose();
  }
});

test('C12 — with nobody to answer, the turn terminates instead of hanging', async () => {
  const h = await createHarness({ perm: true, interactive: false });
  try {
    const session = h.sessions.create({ adapterId: 'fake', cwd: h.dir, onNoAnswer: 'deny' });
    // interactive:false -> onNoAnswer applies immediately, no waiting.
    const turn = await h.sessions.prompt(session.id, 'go', { interactive: false });

    assert.equal(turn.stopReason, 'refusal', 'the deny reached the harness and the turn ended');
    const recorded = [...h.store.sessionRequests(session.id)];
    assert.equal(recorded.length, 1);
    assert.equal(recorded[0]?.phase, 'answered');
    assert.deepEqual(recorded[0]?.outcome, { type: 'selected', optionId: 'no' });
    assert.equal(h.sessions.get(session.id).state, 'done', 'never left blocked');
  } finally {
    await h.dispose();
  }
});

test('C12b — a policy answers without a human', async () => {
  const h = await createHarness({ perm: true, interactive: false, policy: allowGitPolicy });
  try {
    const session = h.sessions.create({ adapterId: 'fake', cwd: h.dir, onNoAnswer: 'deny' });
    const turn = await h.sessions.prompt(session.id, 'go', { interactive: false });

    assert.equal(turn.stopReason, 'end_turn', 'allow_once let it proceed');
    const recorded = [...h.store.sessionRequests(session.id)];
    assert.deepEqual(recorded[0]?.outcome, { type: 'selected', optionId: 'yes' });
    assert.equal(recorded[0]?.answeredBy, 'policy');
  } finally {
    await h.dispose();
  }
});

test('C17 — a pending request expires rather than staying actionable', async () => {
  const h = await createHarness({ perm: true, interactive: true });
  try {
    const session = h.sessions.create({ adapterId: 'fake', cwd: h.dir });

    const request = h.router.raise({
      sessionId: session.id,
      generation: 1,
      adapterId: 'fake',
      parentSessionId: null,
      draft: { kind: 'permission', title: 'stale?', canDefer: false },
    });

    // What a restart does: requests die with their process (ch. 9 §9.8).
    h.router.expireSession(session.id, 'restart');

    assert.equal(h.router.get(request.id)?.phase, 'expired');
    const late = h.router.answer(session.id, request.id, 1, { type: 'approved' });
    assert.equal(late, 'expired', 'never auto-replay a decision after a restart');
  } finally {
    await h.dispose();
  }
});

test('C11 — an adapter that cannot ask must declare what happens with no answer', () => {
  // A harness with no ask channel must not be left waiting: declaring
  // `structured: false` without an `onNoAnswer` is a spec error, refused at build.
  assert.throws(
    () => validateSpec({ id: 'bad', attention: { structured: false } }),
    (error: unknown) => error instanceof AdapterInvalidError && /onNoAnswer/.test(String(error)),
  );
  assert.doesNotThrow(() => validateSpec({ id: 'ok', attention: { structured: false, onNoAnswer: 'deny' } }));
});

test('illegal transitions throw in strict mode and log in prod', () => {
  // idle -> blocked is illegal: only `working` can become blocked.
  assert.throws(() => transition('idle', 'blocked', { strict: true }), /illegal lifecycle transition/);

  const seen: string[] = [];
  const applied = transition('idle', 'blocked', { strict: false, onIllegal: (m) => seen.push(m) });
  assert.equal(applied, 'blocked', 'prod applies and logs rather than crashing');
  assert.equal(seen.length, 1);
});

test('done is reachable only from working', async () => {
  const fsm = await import('../src/core/fsm.ts');
  const sources = (Object.keys(fsm.TRANSITIONS) as Array<keyof typeof fsm.TRANSITIONS>).filter((from) =>
    fsm.TRANSITIONS[from].includes('done'),
  );
  assert.deepEqual(sources, ['working'], 'a turn finishes from working, nowhere else');
});

test('a between-turn operation finishes from working back to idle, as a legal step', () => {
  // compact and shell run as `working`, then settle to `idle`. If that step were illegal,
  // every compaction would log "illegal lifecycle transition" in production.
  assert.doesNotThrow(() => transition('working', 'idle', { strict: true }));
});
