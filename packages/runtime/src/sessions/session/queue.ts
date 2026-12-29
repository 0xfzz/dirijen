/**
 * Per-session FIFO prompt queue (`onBusy: 'queue'`).
 */

import type { PromptOpts, Turn } from '@dirijen/protocol';
import { DirijenError } from '@dirijen/protocol';
import { Effect, Option, Queue } from 'effect';
import type { Bus } from '../../bus.ts';

import { DEFAULT_MAX_QUEUED_PROMPTS } from '../../defaults.ts';

interface QueuedPrompt {
  text: string;
  opts: PromptOpts;
  resolve(turn: Turn): void;
  reject(error: unknown): void;
}

export interface PromptQueue {
  enqueue(sessionId: string, text: string, opts: PromptOpts): Promise<Turn>;
  drain(sessionId: string, dispatch: (text: string, opts: PromptOpts) => Promise<Turn>): void;
  rejectSession(sessionId: string, reason: string): void;
  rejectAll(reason: string): void;
}

export interface PromptQueueOptions {
  /** Maximum prompts waiting behind one session's running turn. */
  maxQueuedPrompts?: number;
}

export function createPromptQueue(bus: Bus, opts: PromptQueueOptions = {}): PromptQueue {
  const queues = new Map<string, Queue.Queue<QueuedPrompt>>();
  const requested = opts.maxQueuedPrompts ?? DEFAULT_MAX_QUEUED_PROMPTS;
  const maxQueuedPrompts = Number.isFinite(requested)
    ? Math.max(1, Math.floor(requested))
    : DEFAULT_MAX_QUEUED_PROMPTS;

  const queueFor = (sessionId: string): Queue.Queue<QueuedPrompt> => {
    const existing = queues.get(sessionId);
    if (existing !== undefined) return existing;
    const created = Effect.runSync(Queue.unbounded<QueuedPrompt>());
    queues.set(sessionId, created);
    return created;
  };

  const rejectSession = (sessionId: string, reason: string): void => {
    const queue = queues.get(sessionId);
    if (queue === undefined) return;
    queues.delete(sessionId);
    const pending = Effect.runSync(Queue.takeAll(queue));
    for (const item of pending) {
      item.reject(new DirijenError('INVALID_STATE', reason, 'The queued prompt was not run.'));
    }
  };

  return {
    enqueue(sessionId, text, opts) {
      const queue = queues.get(sessionId);
      if (queue !== undefined && Effect.runSync(Queue.size(queue)) >= maxQueuedPrompts) {
        return Promise.reject(
          new DirijenError(
            'INVALID_STATE',
            `session '${sessionId}' prompt queue is full at ${maxQueuedPrompts} prompts`,
            'Wait for the running turn, interrupt it, or retry after a queued prompt starts.',
          ),
        );
      }
      return new Promise<Turn>((resolve, reject) => {
        const queue = queueFor(sessionId);
        const item: QueuedPrompt = { text, opts, resolve, reject };
        Effect.runSync(Queue.offer(queue, item));
        const position = Effect.runSync(Queue.size(queue));
        bus.publishRuntime(
          {
            type: 'prompt.queued',
            sessionId,
            text,
            position,
            ...(opts.clientRequestId ? { clientRequestId: opts.clientRequestId } : {}),
          },
          sessionId,
        );
      });
    },

    drain(sessionId, dispatch) {
      const queue = queues.get(sessionId);
      if (queue === undefined) return;
      const polled = Effect.runSync(Queue.poll(queue));
      if (Option.isNone(polled)) {
        queues.delete(sessionId);
        return;
      }
      if (Effect.runSync(Queue.size(queue)) === 0) queues.delete(sessionId);
      const next = polled.value;
      dispatch(next.text, { ...next.opts, onBusy: 'reject' }).then(next.resolve, (error: unknown) => {
        // Fail closed: without a running turn there is no later onSettled to
        // wake the rest of this session's queue, so reject it with the head.
        rejectSession(sessionId, 'an earlier queued prompt failed to start');
        next.reject(error);
      });
    },

    rejectSession,

    rejectAll(reason) {
      for (const sessionId of [...queues.keys()]) rejectSession(sessionId, reason);
    },
  };
}
