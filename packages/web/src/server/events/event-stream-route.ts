/**
 * `/api/events` SSE request handler: history backfill, shared broadcast pump,
 * publish-hook queue, pane/plugin subscriptions, and delta coalescing.
 */

import { errorMessage } from '@dirijen/protocol';
import type { StreamItem } from '@dirijen/web-sdk';
import { HookVetoError, runBefore } from '@dirijen/web-sdk/server';
import * as Cause from 'effect/Cause';
import * as Effect from 'effect/Effect';
import type * as Fiber from 'effect/Fiber';
import * as Queue from 'effect/Queue';
import type { Context } from 'hono';
import { parseBoolQueryDefault } from '../query.ts';
import { createSseResponse, parseOptionalIntQuery, type WireServices } from '../router.ts';
import {
  encodeSseFrame,
  isCoalescableDelta,
  mergeCoalescedDeltaFrames,
  SseDeltaCoalescer,
} from './delta-coalescer.ts';
import type { createSharedEventBroadcaster } from './shared-broadcaster.ts';

export type EventStreamBroadcaster = ReturnType<typeof createSharedEventBroadcaster>;
export type EventStreamFrameCache = WeakMap<
  object,
  { readonly item: StreamItem; readonly bytes: Uint8Array }
>;

export interface EventStreamRouteDeps {
  readonly activeBroadcaster: EventStreamBroadcaster;
  readonly frameCache: EventStreamFrameCache;
  readonly history: WireServices['dirijen']['events']['history'];
  readonly clientState: WireServices['clientState'];
  readonly logBuffer: WireServices['logBuffer'];
  readonly hooks: WireServices['hooks'];
  readonly paneEvents: WireServices['paneEvents'];
  readonly pluginEvents: WireServices['pluginEvents'];
  readonly now: () => number;
}

async function raceWithAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T | undefined> {
  if (signal.aborted) return undefined;
  const raced = Effect.raceFirst(
    Effect.tryPromise({
      try: () => promise,
      catch: (error) => error,
    }),
    Effect.callback<undefined, never>((resume) => {
      if (signal.aborted) {
        resume(Effect.succeed(undefined));
        return Effect.void;
      }
      const onAbort = (): void => {
        resume(Effect.succeed(undefined));
      };
      signal.addEventListener('abort', onAbort, { once: true });
      return Effect.sync(() => signal.removeEventListener('abort', onAbort));
    }),
  );
  try {
    return await Effect.runPromise(raced);
  } catch (error) {
    if (signal.aborted) return undefined;
    throw error;
  }
}

export function handleEventStreamRequest(c: Context, deps: EventStreamRouteDeps): Response {
  const {
    activeBroadcaster,
    frameCache,
    history,
    clientState,
    logBuffer,
    hooks,
    paneEvents,
    pluginEvents,
    now,
  } = deps;
  const sessionId = c.req.query('sessionId');
  const backfill = parseBoolQueryDefault(c.req.query('backfill'), 'backfill', true);
  const sinceHeader = c.req.header('last-event-id');
  const since = parseOptionalIntQuery(c.req.query('since') ?? sinceHeader, 'since');

  return createSseResponse(c, async ({ sendFrame, sendRaw, signal }) => {
    const filter = { ...(sessionId ? { sessionId } : {}) };
    let lastSeq = since ?? -1;
    let ready = false;
    const buffered: Array<{ readonly item: StreamItem; readonly bytes: Uint8Array }> = [];
    let aborted = false;
    let cleaned = false;
    let pluginSeq = now();
    let deltaCoalescer: SseDeltaCoalescer | undefined;
    const deltaArrivalTimes: number[] = [];
    let unsubscribePlugins: () => void = () => {};
    let unsubscribePanes: () => void = () => {};
    let unsubscribeCore: () => void = () => {};
    let publishQueue: Queue.Queue<{ frame: StreamItem; eventId: string }> | null = null;
    let publishWorker: Fiber.Fiber<void> | null = null;

    const cleanup = (): void => {
      if (cleaned) return;
      cleaned = true;
      aborted = true;
      buffered.length = 0;
      signal.removeEventListener('abort', onSignalAbort);
      deltaCoalescer?.clear();
      if (publishWorker !== null) {
        publishWorker.interruptUnsafe();
        publishWorker = null;
      }
      unsubscribeCore();
      unsubscribePlugins();
      unsubscribePanes();
    };
    const onSignalAbort = (): void => {
      aborted = true;
      cleanup();
    };
    signal.addEventListener('abort', onSignalAbort, { once: true });
    if (signal.aborted) {
      cleanup();
      return cleanup;
    }

    const noteDeltaArrival = (item: StreamItem): void => {
      if (!isCoalescableDelta(item)) return;
      const timestamp = now();
      deltaArrivalTimes.push(timestamp);
      const cutoff = timestamp - 1_000;
      for (;;) {
        const first = deltaArrivalTimes[0];
        if (first === undefined || first > cutoff) break;
        deltaArrivalTimes.shift();
      }
    };

    const hasPublishHooks = hooks !== undefined && (hooks.has ? hooks.has('events.onPublish') : true);
    if (hasPublishHooks && hooks !== undefined) {
      const queue = Effect.runSync(Queue.unbounded<{ frame: StreamItem; eventId: string }>());
      publishQueue = queue;
      const activeHooks = hooks;
      publishWorker = Effect.runFork(
        Effect.gen(function* () {
          for (;;) {
            const task = yield* Queue.take(queue);
            if (aborted) continue;
            const outcome = yield* Effect.promise(async () => {
              try {
                const hooked = await runBefore(activeHooks, 'events.onPublish', {
                  item: task.frame,
                });
                return { ok: true as const, vetoed: false as const, hooked };
              } catch (error) {
                if (error instanceof HookVetoError) {
                  return { ok: true as const, vetoed: true as const };
                }
                return { ok: false as const, error };
              }
            });
            if (aborted) continue;
            if (!outcome.ok) {
              logBuffer.push({
                level: 'warn',
                source: 'web',
                message: 'events.onPublish hook failed; forwarding raw stream item',
                data: { error: errorMessage(outcome.error) },
              });
              sendFrame(task.frame, task.eventId);
              continue;
            }
            if (outcome.vetoed) continue;
            sendFrame(outcome.hooked.item ?? task.frame, task.eventId);
          }
        }).pipe(
          Effect.catchCause((cause) => {
            if (!Cause.hasInterruptsOnly(cause)) {
              logBuffer.push({
                level: 'warn',
                source: 'web',
                message: 'events.onPublish worker failed',
                data: { error: String(Cause.squash(cause)) },
              });
            }
            return Effect.void;
          }),
        ),
      );
    }

    const publishFrame = (frame: StreamItem, eventId: string, preEncoded?: Uint8Array): void => {
      if (aborted) return;
      if (!hasPublishHooks || hooks === undefined || publishQueue === null) {
        if (preEncoded !== undefined) sendRaw(preEncoded);
        else sendFrame(frame, eventId);
        return;
      }
      Effect.runSync(Queue.offer(publishQueue, { frame, eventId }));
    };

    const activePluginEvents = pluginEvents;
    unsubscribePlugins = activePluginEvents
      ? activePluginEvents.subscribe((event) => {
          if (aborted) return;
          if (
            sessionId &&
            event.sessionId !== undefined &&
            event.sessionId !== null &&
            event.sessionId !== sessionId
          ) {
            return;
          }
          deltaCoalescer?.flushAll();
          pluginSeq += 1;
          const frame = {
            stream: 'plugin',
            seq: pluginSeq,
            at: event.at,
            sessionId: event.sessionId ?? null,
            pluginId: event.pluginId,
            event: { type: event.type, data: event.data },
            type: event.type,
          };
          sendFrame(frame, String(pluginSeq));
        })
      : () => {};

    deltaCoalescer = new SseDeltaCoalescer({
      shouldCoalesce: () =>
        ready && (activeBroadcaster.subscriberCount() > 1 || deltaArrivalTimes.length >= 25),
      sink: (frames) => {
        if (aborted) return;
        if (!hasPublishHooks && frames.length > 1) {
          const merged = mergeCoalescedDeltaFrames(frames);
          let total = 0;
          for (const frame of merged) {
            total +=
              frame.bytes !== undefined
                ? frame.bytes.byteLength
                : encodeSseFrame(frame.item, frame.eventId).byteLength;
          }
          const joined = new Uint8Array(total);
          let offset = 0;
          for (const frame of merged) {
            const bytes = frame.bytes ?? encodeSseFrame(frame.item, frame.eventId);
            joined.set(bytes, offset);
            offset += bytes.byteLength;
          }
          sendRaw(joined);
          return;
        }
        for (const frame of frames) publishFrame(frame.item, frame.eventId, frame.bytes);
      },
    });

    let paneSeq = now();
    const activePaneEvents = paneEvents ?? clientState.paneEvents;
    unsubscribePanes = activePaneEvents.subscribe((delivered) => {
      if (aborted) return;
      deltaCoalescer?.flushAll();
      paneSeq += 1;
      publishFrame(
        {
          stream: 'pane',
          seq: paneSeq,
          at: delivered.at,
          sessionId: null,
          paneId: delivered.paneId,
          event: delivered.event,
        },
        String(paneSeq),
      );
    });

    const emitEncoded = (item: StreamItem, bytes: Uint8Array): void => {
      if (item.seq <= lastSeq) return;
      lastSeq = item.seq;
      noteDeltaArrival(item);
      if (deltaCoalescer !== undefined) {
        deltaCoalescer.push({ item, eventId: String(item.seq), bytes });
      } else {
        publishFrame(item, String(item.seq), bytes);
      }
    };

    const emitRawHistory = (rawItem: Parameters<typeof clientState.decorateStreamItem>[0]): void => {
      if (rawItem.seq <= lastSeq) return;
      let cached = frameCache.get(rawItem);
      if (cached === undefined) {
        const decorated = clientState.decorateStreamItem(rawItem);
        cached = { item: decorated, bytes: encodeSseFrame(decorated, String(decorated.seq)) };
        frameCache.set(rawItem, cached);
      }
      emitEncoded(cached.item, cached.bytes);
    };

    unsubscribeCore = activeBroadcaster.subscribe({
      onItem(item, bytes) {
        if (aborted) return;
        if (sessionId && item.sessionId !== sessionId) return;
        if (!ready) {
          buffered.push({ item, bytes });
          return;
        }
        emitEncoded(item, bytes);
      },
    });

    try {
      if (backfill || since !== undefined) {
        if (since !== undefined) {
          // Sequence gaps inside a session filtered view are normal because
          // sequence numbers are global. Read the actual unfiltered retained
          // boundary instead of mistaking another session's events for loss.
          const retainedWindow = await raceWithAbort(Promise.resolve(history()), signal);
          if (aborted || retainedWindow === undefined) {
            cleanup();
            return cleanup;
          }
          const oldest = retainedWindow[0];
          if (oldest !== undefined && oldest.seq > since + 1) {
            const fromSeq = since + 1;
            const eventId = String(Math.max(0, fromSeq - 1));
            // Preserve the runtime's existing lag identity: toSeq is the first
            // retained item and the notice carries the previous cursor. Publish
            // it directly because normal event deduping intentionally drops
            // notices whose seq is at/below that cursor.
            publishFrame(
              {
                stream: 'runtime',
                seq: Math.max(0, fromSeq - 1),
                at: now(),
                sessionId: null,
                event: {
                  type: 'stream.lagged',
                  fromSeq,
                  toSeq: oldest.seq,
                  missed: oldest.seq - fromSeq,
                },
              },
              eventId,
            );
          }
        }
        const pastEvents = await raceWithAbort(
          Promise.resolve(
            history({
              ...filter,
              ...(since !== undefined ? { since } : {}),
            }),
          ),
          signal,
        );
        if (aborted || pastEvents === undefined) {
          cleanup();
          return cleanup;
        }
        for (const past of pastEvents) {
          if (aborted) {
            cleanup();
            return cleanup;
          }
          emitRawHistory(past);
        }
      }
      if (aborted) {
        cleanup();
        return cleanup;
      }
      ready = true;
      for (const entry of buffered.splice(0, buffered.length)) {
        if (aborted) {
          cleanup();
          return cleanup;
        }
        emitEncoded(entry.item, entry.bytes);
      }
      return cleanup;
    } catch (error) {
      cleanup();
      throw error;
    }
  });
}
