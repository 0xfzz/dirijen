/**
 * Per-session FIFO prompt queue (`onBusy: 'queue'`).
 */

import type { PromptOpts, Turn } from '@dirijen/protocol';
import { DirijenError } from '@dirijen/protocol';
import type { Bus } from '../../bus.ts';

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

export function createPromptQueue(bus: Bus): PromptQueue {
  const queues = new Map<string, QueuedPrompt[]>();

  const rejectSession = (sessionId: string, reason: string): void => {
    const queue = queues.get(sessionId) ?? [];
    queues.delete(sessionId);
    for (const item of queue) {
      item.reject(new DirijenError('INVALID_STATE', reason, 'The queued prompt was not run.'));
    }
  };

  return {
    enqueue(sessionId, text, opts) {
      return new Promise<Turn>((resolve, reject) => {
        const queue = queues.get(sessionId) ?? [];
        queue.push({ text, opts, resolve, reject });
        queues.set(sessionId, queue);
        bus.publishRuntime(
          {
            type: 'prompt.queued',
            sessionId,
            text,
            position: queue.length,
            ...(opts.clientRequestId ? { clientRequestId: opts.clientRequestId } : {}),
          },
          sessionId,
        );
      });
    },

    drain(sessionId, dispatch) {
      const queue = queues.get(sessionId);
      const next = queue?.shift();
      if (!queue || !next) return;
      if (queue.length === 0) queues.delete(sessionId);
      dispatch(next.text, { ...next.opts, onBusy: 'reject' }).then(next.resolve, next.reject);
    },

    rejectSession,

    rejectAll(reason) {
      for (const sessionId of [...queues.keys()]) rejectSession(sessionId, reason);
    },
  };
}
