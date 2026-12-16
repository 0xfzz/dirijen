/**
 * LIVE: the real `opencode acp`, a real model. Costs tokens, so it is skipped unless
 * you ask for it:
 *
 *   DIRIJEN_LIVE_OPENCODE=1 bun test
 *
 * Verified against `opencode 2.4.3`: memory across turns in one session, a stable native
 * id, a live mode switch, a live model switch (`session/set_config_option`), refusal of an
 * unknown mode or model, an interrupt that ends a held turn as `cancelled`, and its
 * `question` tool arriving as a form the turn resumes on.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AgentSession, AttentionRequestDraft, RunOptions } from '@dirijen/protocol/adapter';
import { createOpencodeAdapter } from '../src/index.ts';

const LIVE = process.env['DIRIJEN_LIVE_OPENCODE'] === '1';
const CWD = new URL('..', import.meta.url).pathname;
/** The free model this wrapper was verified with. */
const MODEL = process.env['DIRIJEN_LIVE_OPENCODE_MODEL'] ?? 'opencode/seaglass-alpha-free';
/** A first turn can take minutes on a free model; the rest take seconds. */
const LIVE_TIMEOUT_MS = 600_000;

const attention: RunOptions['attention'] = {
  canAsk: false,
  interactive: false,
  onNoAnswer: 'deny',
};

async function turn(
  session: AgentSession,
  prompt: string,
  interruptAfterFirstText = false,
): Promise<{ text: string; stopReason: string | undefined }> {
  let text = '';
  let stopReason: string | undefined;
  let interrupted = false;
  for await (const event of session.send({ sessionId: 'live-opencode', cwd: CWD, prompt, attention })) {
    if (event.type === 'text.delta') {
      text += event.text;
      if (interruptAfterFirstText && !interrupted) {
        interrupted = true;
        await session.interrupt?.();
      }
    }
    if (event.type === 'turn.completed') stopReason = event.stopReason;
  }
  return { text, stopReason };
}

test('LIVE opencode — a session remembers across turns and keeps its native id', {
  skip: !LIVE && 'set DIRIJEN_LIVE_OPENCODE=1 to run against the real harness',
  timeout: LIVE_TIMEOUT_MS,
}, async () => {
  const session = await createOpencodeAdapter().openSession!({ sessionId: 'live-opencode', cwd: CWD });
  try {
    const first = await turn(session, 'Remember the word PINEAPPLE. Reply with just OK.');
    assert.equal(first.stopReason, 'end_turn');
    const id = session.nativeId;
    assert.ok(id, 'the harness reported its session id');

    const second = await turn(session, 'What word did I ask you to remember? Reply with just the word.');
    assert.equal(second.stopReason, 'end_turn');
    assert.match(second.text, /PINEAPPLE/i, 'the second turn answered from the first');
    assert.equal(session.nativeId, id, 'the native id did not change');
  } finally {
    await session.close();
  }
});

test('LIVE opencode — a model and a mode switch apply live, and a bad one is refused', {
  skip: !LIVE && 'set DIRIJEN_LIVE_OPENCODE=1 to run against the real harness',
  timeout: LIVE_TIMEOUT_MS,
}, async () => {
  const session = await createOpencodeAdapter().openSession!({ sessionId: 'live-opencode', cwd: CWD });
  try {
    await session.setModel?.(MODEL);
    await session.setMode?.('plan');
    await assert.rejects(session.setMode?.('no-such-mode') ?? Promise.resolve(), { code: 'ADAPTER_FAILED' });
    await assert.rejects(session.setModel?.('opencode/not-a-model') ?? Promise.resolve(), {
      code: 'MODEL_REJECTED',
    });
    const reply = await turn(session, 'Say the single word READY.');
    assert.equal(reply.stopReason, 'end_turn', 'the session still works after refusals');
  } finally {
    await session.close();
  }
});

test('LIVE opencode — interrupt ends a held turn as cancelled, and the session goes on', {
  skip: !LIVE && 'set DIRIJEN_LIVE_OPENCODE=1 to run against the real harness',
  timeout: LIVE_TIMEOUT_MS,
}, async () => {
  const session = await createOpencodeAdapter().openSession!({ sessionId: 'live-opencode', cwd: CWD });
  try {
    const held = await turn(session, 'Count from 1 to 400, one number per line, no other text.', true);
    assert.equal(held.stopReason, 'cancelled');
    const after = await turn(session, 'Reply with just OK.');
    assert.equal(after.stopReason, 'end_turn');
  } finally {
    await session.close();
  }
});

test('LIVE opencode — its question tool reaches the client as a form, and the turn resumes', {
  skip: !LIVE && 'set DIRIJEN_LIVE_OPENCODE=1 to run against the real harness',
  timeout: LIVE_TIMEOUT_MS,
}, async () => {
  const session = await createOpencodeAdapter().openSession!({ sessionId: 'live-opencode', cwd: CWD });
  const asked: AttentionRequestDraft[] = [];
  /** Answer every ask with its first choice, the way a person picking one would. */
  const answering: RunOptions['attention'] = {
    canAsk: true,
    interactive: true,
    onNoAnswer: 'deny',
    onRequest: async (draft) => {
      asked.push(draft);
      const properties = (draft.schema as { properties?: Record<string, { enum?: string[] }> }).properties;
      const values: Record<string, string> = {};
      for (const [key, field] of Object.entries(properties ?? {})) {
        const first = field.enum?.[0];
        if (first !== undefined) values[key] = first;
      }
      return { type: 'submitted', values };
    },
  };

  try {
    let text = '';
    let stopReason: string | undefined;
    for await (const event of session.send({
      sessionId: 'live-opencode',
      cwd: CWD,
      prompt:
        'Use the `question` tool to ask which color I prefer, with options red, green and blue. Wait for the answer, then state which color I picked.',
      attention: answering,
    })) {
      if (event.type === 'text.delta') text += event.text;
      if (event.type === 'turn.completed') stopReason = event.stopReason;
    }

    assert.equal(asked.length, 1, 'the question tool arrived as one form request');
    assert.equal(asked[0]?.kind, 'form');
    // The turn RESUMED on the answer instead of the harness cancelling its own question.
    assert.equal(stopReason, 'end_turn');
    assert.match(text, /red/i, 'the model reported the chosen value back');
  } finally {
    await session.close();
  }
});
