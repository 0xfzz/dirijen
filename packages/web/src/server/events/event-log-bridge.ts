/**
 * Mirrors core session/runtime events into the web `LogBuffer`.
 */

import { toError } from '@dirijen/protocol';
import type { StreamItem } from '@dirijen/web-sdk';
import * as Cause from 'effect/Cause';
import * as Duration from 'effect/Duration';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as Scope from 'effect/Scope';
import type { LogBuffer } from '../log-buffer.ts';
import type { WireServices } from '../router.ts';
import { runNotifyHook } from '../routes/hook-seams.ts';

export interface EventLogBridgeOptions {
  /** Maximum time an `attention.onRequest` hook dispatch may run. */
  readonly hookTimeoutMs?: number;
  /** Optional observer invoked for every live stream item (lifecycle, grants, custom telemetry). */
  readonly onItem?: (item: StreamItem) => void;
}

const DEFAULT_EVENT_HOOK_TIMEOUT_MS = 5_000;

type PermissionStreamItem = Extract<StreamItem, { stream: 'agent' }>;
type PermissionRequest = Extract<PermissionStreamItem['event'], { type: 'permission.request' }>['request'];

function logBridgeFailure(logBuffer: LogBuffer, message: string, cause: Cause.Cause<unknown>): void {
  if (Cause.hasInterruptsOnly(cause)) return;
  logBuffer.push({
    level: 'error',
    source: 'web',
    message,
    data: { cause: Cause.pretty(cause) },
  });
}

/**
 * Mirror core session/runtime events into `logBuffer` so the web Logs panel
 * reflects harness activity even without separate stderr output.
 *
 * The subscription runs as a scoped fiber: hook dispatches are child fibers
 * bounded by `hookTimeoutMs`, stream/loop defects are logged explicitly, and
 * the returned disposer closes the scope (cancelling the fiber and closing the
 * async iterator) instead of leaving a detached fire-and-forget loop behind.
 */
export function attachEventLogBridge(
  dirijen: WireServices['dirijen'],
  logBuffer: LogBuffer,
  hooks?: WireServices['hooks'],
  options: EventLogBridgeOptions = {},
): () => Promise<void> {
  const hookTimeoutMs = Math.max(0, Math.floor(options.hookTimeoutMs ?? DEFAULT_EVENT_HOOK_TIMEOUT_MS));
  const scope = Scope.makeUnsafe();

  const runAttentionHook = (sessionId: string, request: PermissionRequest): Effect.Effect<void> =>
    Effect.tryPromise({
      try: async () => {
        if (hooks !== undefined) {
          await runNotifyHook(hooks, 'attention.onRequest', { sessionId, request });
        }
      },
      catch: (cause) => toError(cause),
    }).pipe(
      Effect.timeoutOrElse({
        duration: Duration.millis(hookTimeoutMs),
        orElse: () => Effect.fail(new Error(`attention.onRequest hook timed out after ${hookTimeoutMs}ms`)),
      }),
      Effect.catchCause((cause) =>
        Effect.sync(() => {
          logBridgeFailure(logBuffer, 'event bridge attention.onRequest hook failed', cause);
        }),
      ),
    );

  const loop = Effect.gen(function* () {
    const iterator = yield* Effect.acquireRelease(
      Effect.sync(() => dirijen.events.subscribe({})[Symbol.asyncIterator]()),
      (it) =>
        Effect.sync(() => {
          try {
            // Do not await: an async generator suspended on a pending `next()`
            // would otherwise hold Scope.close() open indefinitely.
            void it.return?.()?.catch(() => undefined);
          } catch {
            // Closing an already-finished subscription is best-effort.
          }
        }),
    );
    for (;;) {
      const next = yield* Effect.tryPromise({
        try: () => iterator.next(),
        catch: (cause) => toError(cause),
      });
      if (next.done) break;
      const item = next.value;
      try {
        options.onItem?.(item);
      } catch (error) {
        logBuffer.push({
          level: 'error',
          source: 'web',
          message: 'event stream observer failed',
          data: { cause: error instanceof Error ? error.message : String(error) },
        });
      }
      if (item.stream === 'agent' && item.event.type === 'permission.request' && hooks !== undefined) {
        yield* Effect.forkScoped(runAttentionHook(item.sessionId, item.event.request));
      }
      if (item.stream === 'agent' && item.event.type === 'error') {
        logBuffer.push({
          level: 'error',
          source: 'core',
          message: `session ${item.sessionId}: ${item.event.message}`,
          data: { sessionId: item.sessionId, ...(item.event.code ? { code: item.event.code } : {}) },
        });
      } else if (item.stream === 'runtime' && item.event.type === 'prompt.submitted') {
        logBuffer.push({
          level: 'info',
          source: 'core',
          message: `prompt submitted on ${item.sessionId}`,
          data: { sessionId: item.sessionId, turnId: item.event.turnId },
        });
      }
    }
  }).pipe(
    Effect.catchCause((cause) =>
      Effect.sync(() => {
        logBridgeFailure(logBuffer, 'event log bridge stopped unexpectedly', cause);
      }),
    ),
  );

  Effect.runSync(Effect.forkScoped(loop.pipe(Effect.scoped)).pipe(Scope.provide(scope)));

  let disposed = false;
  return () => {
    if (disposed) return Promise.resolve();
    disposed = true;
    return Effect.runPromise(Scope.close(scope, Exit.void)).then(
      () => undefined,
      () => undefined,
    );
  };
}
