/**
 * Deterministic prompt-queue bounds and failure-settlement regressions.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { DirijenError, type Turn } from '@dirijen/protocol';
import { createBus } from '../src/bus.ts';
import { DEFAULT_MAX_QUEUED_PROMPTS } from '../src/defaults.ts';
import { createPromptQueue } from '../src/sessions/session/queue.ts';

const turnFor = (sessionId: string, prompt: string): Turn => ({
  id: 'turn_1',
  sessionId,
  prompt,
  startedAt: 0,
  completedAt: null,
  stopReason: null,
  text: '',
});

test('prompt queue bounds one session without blocking another session', async () => {
  const bus = createBus({ now: () => 0 });
  const queue = createPromptQueue(bus);
  const admitted = Array.from({ length: DEFAULT_MAX_QUEUED_PROMPTS }, (_, index) =>
    queue.enqueue('busy', `waiting-${index}`, {}),
  );

  await assert.rejects(
    () => queue.enqueue('busy', 'over capacity', {}),
    (error: unknown) =>
      error instanceof DirijenError &&
      error.code === 'INVALID_STATE' &&
      error.message.includes('queue is full'),
  );
  assert.equal(bus.history({ types: ['prompt.queued'] }).length, DEFAULT_MAX_QUEUED_PROMPTS);

  const independent = queue.enqueue('independent', 'accepted', {});
  queue.rejectAll('test cleanup');
  await Promise.all([...admitted, independent].map((pending) => assert.rejects(pending)));
  bus.close();
});

test('a failed queue head is reported dropped and the prompt behind it still runs', async () => {
  const bus = createBus({ now: () => 0 });
  const queue = createPromptQueue(bus);
  const head = queue.enqueue('busy', 'head', { clientRequestId: 'req-head' });
  const follower = queue.enqueue('busy', 'follower', {});
  const retained = bus.history().map((item) => item.seq);

  queue.drain('busy', async (text, _opts, queued) => {
    if (text === 'head') throw new Error('dispatch failed');
    queued.started();
    return turnFor('busy', text);
  });
  await assert.rejects(head, /dispatch failed/);
  assert.equal((await follower).prompt, 'follower');
  assert.deepEqual(
    bus.history().map((item) => item.seq),
    [...retained, retained.length + 1],
  );
  assert.deepEqual(
    bus.history({ types: ['prompt.dropped'] }).map((item) => item.event),
    [
      {
        type: 'prompt.dropped',
        sessionId: 'busy',
        text: 'head',
        reason: 'dispatch failed',
        clientRequestId: 'req-head',
      },
    ],
  );
  bus.close();
});
