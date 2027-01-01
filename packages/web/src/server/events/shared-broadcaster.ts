/**
 * Shared core-event subscription pump fanned out to all `/api/events` SSE
 * connections for a wire instance.
 */

import { errorMessage } from '@dirijen/protocol';
import type { StreamItem } from '@dirijen/web-sdk';
import * as Cause from 'effect/Cause';
import * as Duration from 'effect/Duration';
import * as Effect from 'effect/Effect';
import * as Fiber from 'effect/Fiber';
import type { LogBuffer } from '../log-buffer.ts';
import type { WireServices } from '../router.ts';
import { encodeSseFrame } from './delta-coalescer.ts';

export interface SharedSubscriber {
  onItem(item: StreamItem, encodedBytes: Uint8Array): void;
}

export function createSharedEventBroadcaster(
  subscribeEvents: () => ReturnType<WireServices['dirijen']['events']['subscribe']>,
  clientState: WireServices['clientState'],
  logBuffer: LogBuffer,
) {
  const subscribers = new Set<SharedSubscriber>();
  interface PumpState {
    stopping: boolean;
    fiber: Fiber.Fiber<void> | null;
    done: Promise<void>;
  }
  let pump: PumpState | null = null;

  const reportPumpError = (message: string, error: unknown): void => {
    logBuffer.push({
      level: 'warn',
      source: 'web',
      message,
      data: { error: errorMessage(error) },
    });
  };

  const pumpEffect = Effect.gen(function* () {
    type DecoratedInput = Parameters<WireServices['clientState']['decorateStreamItem']>[0];
    const iterator = yield* Effect.acquireRelease(
      Effect.sync(() => subscribeEvents()[Symbol.asyncIterator]()),
      (it) =>
        Effect.promise(() =>
          Promise.resolve(it.return?.()).then(
            () => undefined,
            (error: unknown) => {
              reportPumpError('events broadcaster iterator cleanup failed', error);
            },
          ),
        ).pipe(
          Effect.timeoutOrElse({
            duration: Duration.millis(100),
            orElse: () =>
              Effect.sync(() => {
                reportPumpError('events broadcaster iterator cleanup timed out', new Error('timeout'));
              }),
          }),
          Effect.asVoid,
        ),
    );
    for (;;) {
      if (subscribers.size === 0) return;
      const next = yield* Effect.tryPromise({
        try: () => iterator.next(),
        catch: (error) => error,
      }).pipe(
        Effect.catchCause((cause) => {
          if (!Cause.hasInterruptsOnly(cause)) {
            reportPumpError('events broadcaster read failed', Cause.squash(cause));
          }
          return Effect.succeed({ done: true, value: undefined } as IteratorResult<DecoratedInput>);
        }),
      );
      if (next.done || subscribers.size === 0) return;
      const item = clientState.decorateStreamItem(next.value);
      const bytes = encodeSseFrame(item, String(item.seq));
      for (const sub of subscribers) sub.onItem(item, bytes);
    }
  }).pipe(
    Effect.catchCause((cause) => {
      if (!Cause.hasInterruptsOnly(cause)) {
        reportPumpError('events broadcaster pump failed', Cause.squash(cause));
      }
      return Effect.void;
    }),
  );

  const ensurePump = (): void => {
    const existing = pump;
    if (existing !== null) {
      if (existing.stopping) {
        void existing.done.then(() => {
          if (subscribers.size > 0 && pump === null) ensurePump();
        });
      }
      return;
    }
    const state: PumpState = { stopping: false, fiber: null, done: Promise.resolve() };
    pump = state;
    const fiber = Effect.runFork(Effect.scoped(pumpEffect));
    state.fiber = fiber;
    state.done = Effect.runPromise(Fiber.await(fiber)).then(() => {
      if (pump === state) pump = null;
    });
  };

  const stopIfEmpty = (): void => {
    if (subscribers.size > 0) return;
    const current = pump;
    if (current === null || current.stopping || current.fiber === null) return;
    current.stopping = true;
    const fiber = current.fiber;
    current.done = Effect.runPromise(Fiber.interrupt(fiber)).then(() => {
      if (pump === current) pump = null;
    });
  };

  return {
    subscribe(sub: SharedSubscriber): () => void {
      subscribers.add(sub);
      ensurePump();
      return () => {
        subscribers.delete(sub);
        stopIfEmpty();
      };
    },
    subscriberCount(): number {
      return subscribers.size;
    },
  };
}
