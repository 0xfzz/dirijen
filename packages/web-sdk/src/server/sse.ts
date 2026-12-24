/**
 * Shared zero-overhead SSE streaming response builder exposed to plugins as
 * `createSseResponse`.
 *
 * Writes directly into a single Web-Standard `ReadableStream<Uint8Array>`
 * (avoiding double `TransformStream` hops and per-frame Promise chains), handles
 * immediate cleanup on client abort, `ReadableStream.cancel()`, or enqueue
 * errors, and exposes `encodeSseFrame` + `sendRaw` so multi-client fan-out
 * routes can encode shared frames once across subscribers.
 */

import { errorMessage } from '@dirijen/protocol';
import type { Context } from 'hono';
import { createSseLifecycle } from './sse-lifecycle.ts';

const DEFAULT_SSE_KEEPALIVE_MS = 15_000;
const textEncoder = new TextEncoder();

export function formatSseFrameText(payload: unknown, id?: string): string {
  const data = JSON.stringify(payload);
  return id !== undefined ? `id: ${id}\ndata: ${data}\n\n` : `data: ${data}\n\n`;
}

export function encodeSseFrame(payload: unknown, id?: string): Uint8Array {
  return textEncoder.encode(formatSseFrameText(payload, id));
}

export function createSseResponse(
  c: Context,
  connect: (api: {
    sendFrame: (payload: unknown, id?: string) => void;
    sendRaw: (encodedFrame: Uint8Array) => void;
    sendComment: (text: string) => void;
    signal: AbortSignal;
  }) => Promise<() => void>,
): Response {
  const reqSignal = c.req.raw.signal;
  const connectAbort = new AbortController();
  const lifecycle = createSseLifecycle();
  let controller: ReadableStreamDefaultController<Uint8Array> | undefined;
  let timer: ReturnType<typeof setInterval> | undefined;

  const reportCleanupError = (error: unknown): void => {
    console.debug('[sse] cleanup failed:', errorMessage(error));
  };

  const runCleanup = (): void => {
    lifecycle.runCleanup(reportCleanupError);
  };

  const finish = (): void => {
    if (!lifecycle.markClosed()) return;
    if (!connectAbort.signal.aborted) connectAbort.abort();
    if (timer !== undefined) {
      clearInterval(timer);
      timer = undefined;
    }
    reqSignal?.removeEventListener('abort', finish);
    runCleanup();
    try {
      controller?.close();
    } catch {
      // Stream already closed or errored by runtime transport.
    }
  };

  const enqueueBytes = (bytes: Uint8Array): void => {
    if (lifecycle.isClosed() || controller === undefined) return;
    try {
      controller.enqueue(bytes);
    } catch {
      finish();
    }
  };

  const sendFrame = (payload: unknown, id?: string): void => {
    if (lifecycle.isClosed()) return;
    enqueueBytes(encodeSseFrame(payload, id));
  };

  const sendRaw = (encodedFrame: Uint8Array): void => {
    enqueueBytes(encodedFrame);
  };

  const sendComment = (text: string): void => {
    if (lifecycle.isClosed()) return;
    enqueueBytes(textEncoder.encode(`: ${text}\n\n`));
  };

  const readable = new ReadableStream<Uint8Array>({
    start(ctrl) {
      controller = ctrl;
      if (reqSignal?.aborted) {
        finish();
        return;
      }
      reqSignal?.addEventListener('abort', finish, { once: true });

      void (async () => {
        try {
          lifecycle.setCleanup(
            await connect({ sendFrame, sendRaw, sendComment, signal: connectAbort.signal }),
          );
          if (lifecycle.isClosed()) {
            runCleanup();
            return;
          }
          sendComment('live');
          timer = setInterval(() => {
            sendComment('ping');
          }, DEFAULT_SSE_KEEPALIVE_MS);
        } catch (error) {
          console.debug('[sse] connect failed:', errorMessage(error));
          finish();
        }
      })();
    },
    cancel() {
      finish();
    },
  });

  return new Response(readable, {
    status: 200,
    headers: {
      'content-type': 'text/event-stream',
      // `no-transform`: proxies must not buffer/compress the stream;
      // `x-accel-buffering: no`: nginx/Ingress must pass frames through
      // immediately instead of accumulating them.
      'cache-control': 'no-cache, no-transform',
      'x-accel-buffering': 'no',
      connection: 'keep-alive',
    },
  });
}
