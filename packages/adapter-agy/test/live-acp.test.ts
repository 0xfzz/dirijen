/**
 * LIVE: the real `agy acp`, a real model. Costs tokens, so it is skipped unless asked for:
 *
 *   DIRIJEN_LIVE_AGY=1 bun test
 *
 * Verified 2026-11-29 against `agy 1.5.19`: memory across turns in one session, a stable
 * native id, and an interrupt that ends a held turn as `cancelled` (`session/cancel`).
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AgentSession, RunOptions } from '@dirijen/protocol/adapter';
import { createAgyAdapter } from '../src/index.ts';

const LIVE = process.env['DIRIJEN_LIVE_AGY'] === '1';
const CWD = new URL('..', import.meta.url).pathname;
const LIVE_TIMEOUT_MS = 300_000;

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
  for await (const event of session.send({ sessionId: 'live-agy', cwd: CWD, prompt, attention })) {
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

test('LIVE agy — a session remembers across turns and keeps its native id', {
  skip: !LIVE && 'set DIRIJEN_LIVE_AGY=1 to run against the real harness',
  timeout: LIVE_TIMEOUT_MS,
}, async () => {
  const session = await createAgyAdapter().openSession!({ sessionId: 'live-agy', cwd: CWD });
  try {
    const id = session.nativeId;
    assert.ok(id, 'the harness reported its session id at setup');
    const first = await turn(session, 'Remember the word PINEAPPLE. Reply with just OK.');
    assert.equal(first.stopReason, 'end_turn');
    const second = await turn(session, 'What word did I ask you to remember? Reply with just the word.');
    assert.equal(second.stopReason, 'end_turn');
    assert.match(second.text, /PINEAPPLE/i, 'the second turn answered from the first');
    assert.equal(session.nativeId, id, 'the native id did not change');
  } finally {
    await session.close();
  }
});

test('LIVE agy — interrupt ends a held turn as cancelled, and the session goes on', {
  skip: !LIVE && 'set DIRIJEN_LIVE_AGY=1 to run against the real harness',
  timeout: LIVE_TIMEOUT_MS,
}, async () => {
  const session = await createAgyAdapter().openSession!({ sessionId: 'live-agy', cwd: CWD });
  try {
    const held = await turn(session, 'Count from 1 to 400, one number per line, no other text.', true);
    assert.equal(held.stopReason, 'cancelled');
    const after = await turn(session, 'Reply with just OK.');
    assert.equal(after.stopReason, 'end_turn');
  } finally {
    await session.close();
  }
});
