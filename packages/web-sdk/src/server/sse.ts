/**
 * Shared SSE streaming adapter over Hono's `streamSSE`, exposed to plugins as
 * `createSseResponse`.
 *
 * Runs `connect`, keeps the connection open with periodic comment heartbeats
 * until the client aborts, and guarantees serialized writes and cleanup so a
 * plugin cannot corrupt the frame stream with concurrent writes.
 */

import type { Context } from 'hono';
import { streamSSE } from 'hono/streaming';

const DEFAULT_SSE_KEEPALIVE_MS = 15_000;

export function createSseResponse(
  c: Context,
  connect: (api: {
    sendFrame: (payload: unknown, id?: string) => void;
    sendComment: (text: string) => void;
  }) => Promise<() => void>,
): Response {
  return streamSSE(c, async (stream) => {
    let closed = false;
    let writeChain = Promise.resolve();

    const enqueue = (fn: () => Promise<unknown>): void => {
      if (closed) return;
      writeChain = writeChain
        .then(async () => {
          await fn();
        })
        .catch((error: unknown) => {
          if (!closed) {
            console.debug('[sse] write failed:', error instanceof Error ? error.message : String(error));
          }
        });
    };

    const sendFrame = (payload: unknown, id?: string): void => {
      const data = JSON.stringify(payload);
      enqueue(() => stream.writeSSE(id !== undefined ? { id, data } : { data }));
    };

    const sendComment = (text: string): void => {
      enqueue(() => stream.write(`: ${text}\n\n`));
    };

    let cleanup: (() => void) | undefined;

    await new Promise<void>((resolveDone) => {
      let timer: ReturnType<typeof setInterval> | undefined;

      const finish = (): void => {
        if (closed) return;
        closed = true;
        if (timer !== undefined) clearInterval(timer);
        cleanup?.();
        cleanup = undefined;
        resolveDone();
      };

      stream.onAbort(finish);

      void (async () => {
        try {
          cleanup = await connect({ sendFrame, sendComment });
          if (closed) {
            cleanup();
            cleanup = undefined;
            return;
          }
          sendComment('live');
          timer = setInterval(() => {
            sendComment('ping');
          }, DEFAULT_SSE_KEEPALIVE_MS);
        } catch (error) {
          console.debug('[sse] connect failed:', error instanceof Error ? error.message : String(error));
          finish();
        }
      })();
    });
  });
}
