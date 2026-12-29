/**
 * Deterministic prompt-queue bounds and failure-settlement regressions.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { DirijenError } from '@dirijen/protocol';
import { createBus } from '../src/bus.ts';
import { DEFAULT_MAX_QUEUED_PROMPTS } from '../src/defaults.ts';
import { createPromptQueue } from '../src/sessions/session/queue.ts';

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

test('a failed queue head rejects its remainder but retains already published events', async () => {
  const bus = createBus({ now: () => 0 });
  bus.publishRuntime(
    {
      type: 'session.created',
      sessionId: 'busy',
      adapterId: 'fake',
      parentSessionId: null,
      cwd: '/workspace',
    },
    'busy',
  );
  const queue = createPromptQueue(bus);
  const head = queue.enqueue('busy', 'head', {});
  const remainder = queue.enqueue('busy', 'remainder', {});
  const retained = bus.history().map((item) => item.seq);

  queue.drain('busy', async () => {
    throw new Error('dispatch failed');
  });
  await assert.rejects(head, /dispatch failed/);
  await assert.rejects(
    remainder,
    (error: unknown) => error instanceof DirijenError && error.code === 'INVALID_STATE',
  );
  assert.deepEqual(
    bus.history().map((item) => item.seq),
    retained,
  );
  assert.deepEqual(
    bus.history({ types: ['prompt.queued'] }).map((item) => item.seq),
    retained.slice(1),
  );
  bus.close();
});
