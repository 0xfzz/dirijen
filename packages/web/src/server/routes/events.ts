/**
 * Live SSE event stream and server/core diagnostic log routes.
 */

import { errorMessage, toError } from '@dirijen/protocol';
import type { LogLevel, LogSource, StreamItem } from '@dirijen/web-sdk';
import { Cause, Duration, Effect, Exit, Fiber, Queue, Scope } from 'effect';
import { HttpError } from '../http.ts';
import type { LogBuffer } from '../log-buffer.ts';
import { createSseResponse, parseOptionalIntQuery, type WireModule, type WireServices } from '../router.ts';

const sseEncoder = new TextEncoder();

function encodeSseFrame(payload: unknown, id?: string): Uint8Array {
  const data = JSON.stringify(payload);
  return sseEncoder.encode(id !== undefined ? `id: ${id}\ndata: ${data}\n\n` : `data: ${data}\n\n`);
}

const sharedFrameCacheByState = new WeakMap<
  object,
  WeakMap<object, { readonly item: StreamItem; readonly bytes: Uint8Array }>
>();

function getSharedFrameCache(
  key: object,
): WeakMap<object, { readonly item: StreamItem; readonly bytes: Uint8Array }> {
  let cache = sharedFrameCacheByState.get(key);
  if (cache === undefined) {
    cache = new WeakMap();
    sharedFrameCacheByState.set(key, cache);
  }
  return cache;
}

const VALID_LOG_LEVELS = new Set<LogLevel>(['debug', 'info', 'warn', 'error']);
const PLUGIN_LOG_SOURCE_RE = /^plugin:[a-z0-9][a-z0-9-]*$/;

function isValidLogSource(value: string): value is LogSource {
  return value === 'web' || value === 'core' || PLUGIN_LOG_SOURCE_RE.test(value);
}

function parseLogFilters(query: Record<string, string | undefined>): {
  afterId?: number;
  level?: LogLevel;
  source?: LogSource;
  limit?: number;
} {
  const afterId = parseOptionalIntQuery(query['afterId'], 'afterId');
  const limit = parseOptionalIntQuery(query['limit'], 'limit');

  let level: LogLevel | undefined;
  if (query['level'] !== undefined && query['level'] !== '') {
    if (!VALID_LOG_LEVELS.has(query['level'] as LogLevel)) {
      throw new HttpError(400, 'INVALID_QUERY', `invalid log level '${query['level']}'`);
    }
    level = query['level'] as LogLevel;
  }

  let source: LogSource | undefined;
  if (query['source'] !== undefined && query['source'] !== '') {
    if (!isValidLogSource(query['source'])) {
      throw new HttpError(400, 'INVALID_QUERY', `invalid log source '${query['source']}'`);
    }
    source = query['source'] as LogSource;
  }

  return {
    ...(afterId !== undefined ? { afterId } : {}),
    ...(level !== undefined ? { level } : {}),
    ...(source !== undefined ? { source } : {}),
    ...(limit !== undefined ? { limit } : {}),
  };
}

export interface EventLogBridgeOptions {
  /** Maximum time an `attention.onRequest` hook dispatch may run. */
  readonly hookTimeoutMs?: number;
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
          await hooks.run('attention.onRequest', { sessionId, request });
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

interface SharedSubscriber {
  onItem(item: StreamItem, encodedBytes: Uint8Array): void;
}

/** One not-yet-published SSE frame (already seq-deduped by the caller). */
export interface PendingSseFrame {
  readonly item: StreamItem;
  readonly eventId: string;
  readonly bytes?: Uint8Array | undefined;
}

export interface SseDeltaCoalescerOptions {
  /** Micro-window in ms. Default 8. */
  readonly windowMs?: number;
  /** Whether burst deltas may be buffered right now (checked per delta). */
  readonly shouldCoalesce: () => boolean;
  /** Publish one flushed batch (single frame, or one session's window). */
  readonly sink: (frames: readonly PendingSseFrame[]) => void;
  /** Timer injection for tests. Default: unref'd `setTimeout`. */
  readonly schedule?: (run: () => void, delayMs: number) => unknown;
  readonly unschedule?: (handle: unknown) => void;
}

export const SSE_DELTA_COALESCE_WINDOW_MS = 8;

/** Only streaming text/thinking deltas are ever buffered; everything else is immediate. */
export function isCoalescableDelta(item: StreamItem): boolean {
  return (
    item.stream === 'agent' && (item.event.type === 'text.delta' || item.event.type === 'thinking.delta')
  );
}

type DeltaEvent = {
  readonly type: 'text.delta' | 'thinking.delta';
  readonly text: string;
  readonly agentId?: string;
};

function deltaEventOf(item: StreamItem): DeltaEvent | null {
  if (item.stream !== 'agent') return null;
  const event = item.event;
  if (event.type === 'text.delta' || event.type === 'thinking.delta') return event;
  return null;
}

function deltaTextOf(item: StreamItem): string | null {
  return deltaEventOf(item)?.text ?? null;
}

function compatibleDeltas(a: StreamItem, b: StreamItem): boolean {
  const eventA = deltaEventOf(a);
  const eventB = deltaEventOf(b);
  if (eventA === null || eventB === null) return false;
  if (a.stream !== 'agent' || b.stream !== 'agent') return false;
  if (eventA.type !== eventB.type) return false;
  if (a.sessionId !== b.sessionId) return false;
  if (a.adapterId !== b.adapterId) return false;
  if (a.parentSessionId !== b.parentSessionId) return false;
  if (a.turnId !== b.turnId) return false;
  return eventA.agentId === eventB.agentId;
}

/**
 * Merge consecutive same-turn text/thinking deltas into a single frame with
 * concatenated text and the LAST delta's `seq`/`at` (so the client's resume
 * cursor stays at the highest sequence number). Wire-level semantic
 * coalescing: a burst of N deltas costs one frame's JSON overhead instead of
 * N (~50-200 bytes per delta → ~1 byte per token). Non-delta items and deltas
 * for different turns/agents are left untouched and order is preserved.
 */
export function mergeCoalescedDeltaFrames(frames: readonly PendingSseFrame[]): PendingSseFrame[] {
  if (frames.length <= 1) return [...frames];
  const out: PendingSseFrame[] = [];
  let pending: PendingSseFrame | null = null;
  let lastFrame: PendingSseFrame | null = null;
  let text = '';
  const flush = (): void => {
    if (pending === null || lastFrame === null) return;
    if (pending === lastFrame) {
      out.push(pending);
    } else {
      const item = lastFrame.item;
      const event = deltaEventOf(item);
      if (item.stream === 'agent' && event !== null) {
        const mergedItem: StreamItem = {
          ...item,
          event: { ...event, text },
        };
        out.push({
          item: mergedItem,
          eventId: lastFrame.eventId,
          bytes: encodeSseFrame(mergedItem, lastFrame.eventId),
        });
      } else {
        out.push(pending, lastFrame);
      }
    }
    pending = null;
    lastFrame = null;
    text = '';
  };
  for (const frame of frames) {
    const textPart = deltaTextOf(frame.item);
    if (textPart === null) {
      flush();
      out.push(frame);
      continue;
    }
    if (pending !== null && lastFrame !== null && compatibleDeltas(pending.item, frame.item)) {
      lastFrame = frame;
      text += textPart;
    } else {
      flush();
      pending = frame;
      lastFrame = frame;
      text = textPart;
    }
  }
  flush();
  return out;
}

/**
 * Per-connection micro-coalescer for burst `text.delta`/`thinking.delta`
 * frames. When `shouldCoalesce()` allows it, deltas are buffered per session
 * for one short window and handed to the sink as a batch (the sink preserves
 * the exact wire bytes). Any non-delta frame flushes that session's pending
 * batch first, then publishes immediately, so terminal/state/attention
 * frames never wait behind deltas and per-session order is preserved.
 * `clear()` drops pending frames on disconnect (a reconnect replays from
 * the last received seq) and cancels the timer.
 */
export class SseDeltaCoalescer {
  readonly #windowMs: number;
  readonly #shouldCoalesce: () => boolean;
  readonly #sink: (frames: readonly PendingSseFrame[]) => void;
  readonly #schedule: (run: () => void, delayMs: number) => unknown;
  readonly #unschedule: (handle: unknown) => void;
  readonly #pending = new Map<string, PendingSseFrame[]>();
  #timer: unknown = null;
  #timerArmed = false;

  constructor(options: SseDeltaCoalescerOptions) {
    this.#windowMs = options.windowMs ?? SSE_DELTA_COALESCE_WINDOW_MS;
    this.#shouldCoalesce = options.shouldCoalesce;
    this.#sink = options.sink;
    this.#schedule =
      options.schedule ??
      ((run, delayMs) => {
        const timer = setTimeout(run, delayMs);
        if (
          typeof timer === 'object' &&
          timer !== null &&
          'unref' in timer &&
          typeof timer.unref === 'function'
        ) {
          timer.unref();
        }
        return timer;
      });
    this.#unschedule =
      options.unschedule ?? ((handle) => clearTimeout(handle as ReturnType<typeof setTimeout>));
  }

  push(frame: PendingSseFrame): void {
    if (isCoalescableDelta(frame.item)) {
      if (this.#shouldCoalesce()) {
        const key = frame.item.sessionId ?? '';
        const bucket = this.#pending.get(key) ?? [];
        bucket.push(frame);
        this.#pending.set(key, bucket);
        this.#armTimer();
        return;
      }
    } else {
      this.flushSession(frame.item.sessionId ?? '');
    }
    this.#sink([frame]);
  }

  flushSession(sessionId: string): void {
    const bucket = this.#pending.get(sessionId);
    if (bucket === undefined) return;
    this.#pending.delete(sessionId);
    if (this.#pending.size === 0) this.#disarmTimer();
    this.#sink(bucket);
  }

  flushAll(): void {
    for (const key of [...this.#pending.keys()]) {
      this.flushSession(key);
    }
  }

  clear(): void {
    this.#pending.clear();
    this.#disarmTimer();
  }

  get pendingCount(): number {
    let count = 0;
    for (const bucket of this.#pending.values()) count += bucket.length;
    return count;
  }

  #armTimer(): void {
    if (this.#timerArmed) return;
    this.#timerArmed = true;
    this.#timer = this.#schedule(() => {
      this.#timerArmed = false;
      this.#timer = null;
      this.flushAll();
    }, this.#windowMs);
  }

  #disarmTimer(): void {
    if (!this.#timerArmed) return;
    this.#timerArmed = false;
    this.#unschedule(this.#timer);
    this.#timer = null;
  }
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

function createSharedEventBroadcaster(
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

export const eventRoutes: WireModule = {
  name: 'events',
  register(app, { dirijen, clientState, logBuffer, hooks, paneEvents, pluginEvents }) {
    let broadcaster: ReturnType<typeof createSharedEventBroadcaster> | null = null;
    const frameCache = getSharedFrameCache(clientState);

    app.get('/api/events', (c) => {
      const activeBroadcaster =
        broadcaster ??
        createSharedEventBroadcaster(() => dirijen.events.subscribe({}), clientState, logBuffer);
      broadcaster = activeBroadcaster;
      const sessionId = c.req.query('sessionId');
      const backfill = c.req.query('backfill') !== '0' && c.req.query('backfill') !== 'false';
      const sinceHeader = c.req.header('last-event-id');
      const since = parseOptionalIntQuery(c.req.query('since') ?? sinceHeader, 'since');

      return createSseResponse(c, async ({ sendFrame, sendRaw, signal }) => {
        const filter = { ...(sessionId ? { sessionId } : {}) };
        let lastSeq = since ?? -1;
        let ready = false;
        const buffered: Array<{ readonly item: StreamItem; readonly bytes: Uint8Array }> = [];
        let aborted = false;
        let cleaned = false;
        let pluginSeq = Date.now();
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
          const now = Date.now();
          deltaArrivalTimes.push(now);
          const cutoff = now - 1_000;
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
                    const hooked = (await activeHooks.run('events.onPublish', {
                      item: task.frame,
                    })) as { item?: StreamItem; cancel?: boolean };
                    return { ok: true as const, hooked };
                  } catch (error) {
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
                if (outcome.hooked?.cancel === true) continue;
                sendFrame(outcome.hooked?.item ?? task.frame, task.eventId);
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

        let paneSeq = Date.now();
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
            const pastEvents = await raceWithAbort(
              Promise.resolve(
                dirijen.events.history({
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
    });

    app.get('/api/logs', (c) => {
      const filters = parseLogFilters({
        afterId: c.req.query('afterId'),
        level: c.req.query('level'),
        source: c.req.query('source'),
        limit: c.req.query('limit'),
      });
      return c.json(
        {
          entries: logBuffer.list(filters),
          lastId: logBuffer.lastId(),
        },
        200,
      );
    });

    app.get('/api/logs/stream', (c) => {
      const lastEventId = c.req.header('last-event-id');
      const backfill = c.req.query('backfill') !== '0' && c.req.query('backfill') !== 'false';
      const filters = parseLogFilters({
        afterId: c.req.query('afterId') ?? lastEventId,
        level: c.req.query('level'),
        source: c.req.query('source'),
        limit: c.req.query('limit'),
      });

      return createSseResponse(c, async ({ sendFrame }) => {
        let lastSent = filters.afterId ?? 0;
        const unsubscribe = logBuffer.subscribe((entry) => {
          if (entry.id <= lastSent) return;
          if (filters.level !== undefined && entry.level !== filters.level) return;
          if (filters.source !== undefined && entry.source !== filters.source) return;
          lastSent = entry.id;
          sendFrame(entry, String(entry.id));
        });

        if (backfill) {
          for (const past of logBuffer.list(filters)) {
            if (past.id <= lastSent) continue;
            lastSent = past.id;
            sendFrame(past, String(past.id));
          }
        }

        return unsubscribe;
      });
    });
  },
};
