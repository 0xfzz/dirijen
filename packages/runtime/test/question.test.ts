/**
 * Decision questions — the `question` attention kind (ch. 9 §9.2).
 *
 * The distinction this file pins down, because getting it wrong hangs a turn or
 * loses a question:
 *
 *   blocking     a permission prompt: the turn is WAITING, the answer resumes it
 *                in place.                       (a mid-turn permission request)
 *
 *   turn-ending  the agent asks and FINISHES the turn: the answer is the NEXT
 *                turn.                          (a question tool that ends the turn)
 *
 * How a REAL harness's question maps onto this lives in that harness's wrapper.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AttentionRequestDraft } from '@dirijen/protocol';
import { createHarness } from './helpers.ts';

const asRecord = (v: unknown): Record<string, unknown> | undefined =>
  typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;
const get = (obj: unknown, ...keys: string[]): unknown => {
  let cur: unknown = obj;
  for (const key of keys) cur = asRecord(cur)?.[key];
  return cur;
};
const str = (v: unknown): string | undefined => (typeof v === 'string' && v.length > 0 ? v : undefined);

test('Q2b — a DIFFERENT harness vocabulary needs only a different function', () => {
  // The agnosticism bet, tested: a second harness with camelCase fields, nested
  // payloads and object-shaped options maps with no change to core at all — its
  // reading lives in its own adapter.
  const otherQuestion = (update: unknown): AttentionRequestDraft | null => {
    if (get(update, 'type') !== 'prompt_user') return null;
    const asks = get(update, 'payload', 'asks');
    if (!Array.isArray(asks)) return null;

    const questions: NonNullable<AttentionRequestDraft['questions']> = [];
    for (const [index, ask] of asks.entries()) {
      const prompt = str(get(ask, 'text'));
      if (!prompt) continue;
      const choices = get(ask, 'choices');
      const options = Array.isArray(choices)
        ? choices.map((choice, i) => ({
            id: str(get(choice, 'key')) ?? `opt_${i}`,
            label: str(get(choice, 'display')) ?? String(choice),
            kind: 'other' as const,
            severity: 'normal' as const,
          }))
        : undefined;
      questions.push({
        id: `q${index + 1}`,
        prompt,
        ...(options !== undefined ? { options } : {}),
        multi: get(ask, 'allowMany') === true,
      });
    }
    if (questions.length === 0) return null;

    return {
      kind: 'question',
      behaviour: 'blocking',
      title: questions[0]?.prompt ?? 'A question',
      questions,
      canDefer: true,
    };
  };

  const draft = otherQuestion({
    type: 'prompt_user',
    payload: {
      asks: [
        {
          text: 'Pick a region',
          allowMany: true,
          choices: [
            { key: 'eu', display: 'Europe' },
            { key: 'us', display: 'United States' },
          ],
        },
      ],
    },
  });

  assert.ok(draft, 'a different shape maps with no code change');
  assert.equal(draft.behaviour, 'blocking');
  assert.equal(draft.questions?.[0]?.prompt, 'Pick a region');
  assert.equal(draft.questions?.[0]?.multi, true);
  assert.deepEqual(
    draft.questions?.[0]?.options?.map((o) => o.label),
    ['Europe', 'United States'],
  );
  assert.deepEqual(
    draft.questions?.[0]?.options?.map((o) => o.id),
    ['eu', 'us'],
  );
});

test('Q3 — a turn-ending ask does not block: the turn completes', async () => {
  // This is the bug the real CLI exposed: the request is raised DURING the turn
  // but the harness finishes, so waiting for an answer would hang until timeout.
  const h = await createHarness({ structured: true, askQuestion: true });
  try {
    const session = await h.sessions.create({
      adapterId: 'fake',
      cwd: h.dir,
      onNoAnswer: 'deny',
    });

    const turn = await h.sessions.prompt(session.id, 'ask me something', { interactive: true });
    assert.equal(turn.stopReason, 'end_turn', 'the turn ends rather than hanging');

    // The question survives the turn: it is still the user's to answer.
    const pending = await h.router.list({ sessionId: session.id });
    assert.equal(pending.length, 1, 'the question is still pending');
    assert.equal(pending[0]?.kind, 'question');
    assert.equal(pending[0]?.behaviour, 'turn-ending');
    assert.equal(
      (await h.sessions.get(session.id)).state,
      'blocked',
      'a turn-ending ask leaves the session blocked, with no turn running',
    );
  } finally {
    await h.dispose();
  }
});

test('Q4 — answering a turn-ending ask clears it and leaves the session promptable', async () => {
  const h = await createHarness({ structured: true, askQuestion: true });
  try {
    const session = await h.sessions.create({ adapterId: 'fake', cwd: h.dir, onNoAnswer: 'deny' });
    await h.sessions.prompt(session.id, 'ask me something', { interactive: true });

    const [request] = await h.router.list({ sessionId: session.id });
    assert.ok(request);
    const acceptance = await h.router.answer(session.id, request.id, request.generation, {
      type: 'selected',
      optionId: '1:Postgres',
    });
    assert.equal(acceptance, 'accepted', 'the answer is recorded');

    assert.deepEqual(
      await h.router.list({ sessionId: session.id }),
      [],
      'an answered question is no longer pending',
    );

    // The session must accept the next turn — the answer IS the next turn.
    const next = await h.sessions.prompt(session.id, 'Postgres', { interactive: false });
    assert.equal(next.stopReason, 'end_turn');
  } finally {
    await h.dispose();
  }
});
