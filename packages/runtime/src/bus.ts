/**
 * The event bus.
 *
 * Ordered, sequence-numbered, multi-consumer, with bounded memory. `seq` is
 * monotonic across the whole runtime so a client can reconnect and backfill with
 * `subscribe({ since })` without gaps or duplicates (ch. 7 §7.5).
 *
 * Backpressure: `AsyncIterable` gives a slow consumer exactly the backpressure it
 * asks for, but an *agent* must never stall because a browser tab is slow. So
 * each subscriber has a bounded queue, and on overflow we drop the oldest and
 * inject an honest `stream.lagged` notice telling the consumer to backfill. No
 * unbounded buffering, no silent loss, no producer stall.
 *
 * Retention is a ring buffer (O(1) push/evict — no array splice on the hot
 * path), mirrored into a per-session bucket that shares the same eviction
 * order, so `itemsFor` / session-scoped `history` never scan the whole log.
 *
 * Subscriber buffering uses Effect `Queue` behind the existing `Bus` port; the
 * async-iterable consumer stays a thin wake-based bridge rather than an Effect
 * `Stream` so callers keep the plain `AsyncIterable<StreamItem>` contract.
 */
import type { AgentEvent, DirijenEvent, EventFilter, RuntimeEvent, StreamItem } from '@dirijen/protocol';
import { toDirijenEvent } from '@dirijen/protocol';
import { Effect, Exit, Option, Queue } from 'effect';
import { DEFAULT_HISTORY_LIMIT, RUNTIME_DEFAULTS } from './defaults.ts';
import { RingBuffer } from './ring-buffer.ts';
import { firstIndexAfterSeq } from './sequence.ts';

export interface PublishAgent {
  sessionId: string;
  adapterId: string;
  parentSessionId: string | null;
  /** The core turn this event belongs to, when it is inside one. */
  turnId?: string;
  event: AgentEvent;
}

export interface BusOptions {
  /** How many items to retain for backfill. */
  historyLimit?: number;
  /** Per-subscriber queued items before we declare it lagging. */
  subscriberLimit?: number;
  /** Clock source for item timestamps; defaults to `Date.now`. */
  now?: () => number;
  /** Every item, in order — the store uses this to append its log. */
  onItem?: (item: StreamItem) => void;
}

export interface Bus {
  publishAgent(input: PublishAgent): StreamItem;
  publishRuntime(event: RuntimeEvent, sessionId: string | null): StreamItem;
  subscribe(filter?: EventFilter): AsyncIterable<StreamItem>;
  /** Everything retained, oldest first. */
  items(): readonly StreamItem[];
  /** Retained items for one session, oldest first. */
  itemsFor(sessionId: string): StreamItem[];
  /**
   * Replay the retained log, oldest first, applying the SAME predicate
   * `subscribe` applies — so `history({ since })` followed by a live
   * `subscribe({ since })` joins with no gap, no duplicate, and no second filter
   * to keep in step. Runtime items are included.
   */
  history(filter?: EventFilter): StreamItem[];
  /** The same replay, flattened to agent events with provenance. */
  agentHistory(filter?: EventFilter): DirijenEvent[];
  /** Restore history after a restart. Does not notify subscribers. */
  seed(items: readonly StreamItem[]): void;
  /** Optional capability: expose the retained boundary without widening the history API. */
  oldestRetained?(sessionId?: string): StreamItem | undefined;
  lastSeq(): number;
  /** The newest retained `seq` for one session (the `null` bucket = runtime-global items), or 0. */
  lastSeqFor(sessionId: string | null): number;
  subscriberCount(): number;
  close(): void;
}

const matches = (item: StreamItem, filter: EventFilter | undefined): boolean => {
  if (!filter) return true;
  if (filter.since !== undefined && item.seq <= filter.since) return false;
  if (filter.sessionId && item.sessionId !== filter.sessionId) return false;
  if (item.stream === 'agent') {
    if (filter.adapterId && item.adapterId !== filter.adapterId) return false;
    if (filter.turnId && item.turnId !== filter.turnId) return false;
  } else if (filter.turnId) {
    return false;
  } else if (filter.includeRuntime === false) {
    return false;
  }
  // ONE `types` check, for both streams. Keeping it inside the agent branch (as it
  // was) silently let every runtime item through a `types` filter — invisible while
  // `history()` returned agent events only, and a leak the moment it did not.
  if (filter.types && !filter.types.includes(item.event.type)) return false;
  return true;
};

const isLagged = (item: StreamItem): boolean =>
  item.stream === 'runtime' && item.event.type === 'stream.lagged';

const firstIndexAfter = (buffer: RingBuffer<StreamItem>, since: number): number =>
  firstIndexAfterSeq({ length: buffer.size, at: (index) => buffer.at(index) }, since);

const collectMatching = (
  buffer: RingBuffer<StreamItem>,
  filter: EventFilter | undefined,
  start: number,
): StreamItem[] => {
  const out: StreamItem[] = [];
  for (let i = start; i < buffer.size; i += 1) {
    const item = buffer.at(i);
    if (item !== undefined && matches(item, filter)) out.push(item);
  }
  return out;
};

export function createBus(opts: BusOptions = {}): Bus {
  const historyLimit = Math.max(1, Math.floor(opts.historyLimit ?? DEFAULT_HISTORY_LIMIT));
  const subscriberLimit = Math.max(
    1,
    Math.floor(opts.subscriberLimit ?? RUNTIME_DEFAULTS.bus.subscriberLimit),
  );
  const now = opts.now ?? Date.now;

  const log = new RingBuffer<StreamItem>(historyLimit);
  const bySession = new Map<string | null, RingBuffer<StreamItem>>();
  let seq = 0;

  interface Subscriber {
    filter: EventFilter | undefined;
    /** Bounded Effect queue; overflow drops the oldest item and records the gap. */
    queue: Queue.Queue<StreamItem>;
    droppedFrom: number;
    droppedCount: number;
    wake: (() => void) | null;
    finished: boolean;
  }

  const subscribers = new Set<Subscriber>();

  const bucketFor = (sessionId: string | null): RingBuffer<StreamItem> => {
    let bucket = bySession.get(sessionId);
    if (!bucket) {
      bucket = new RingBuffer<StreamItem>(historyLimit);
      bySession.set(sessionId, bucket);
    }
    return bucket;
  };

  /**
   * Retain one item in the global ring and its session bucket. When the global
   * ring evicts its head, the same item leaves the head of its bucket (buckets
   * are appended in the same order), and an emptied bucket is dropped so the
   * map cannot grow one entry per historical session forever.
   */
  const retain = (item: StreamItem): void => {
    const evicted = log.push(item);
    if (evicted !== undefined) {
      const evictedKey = evicted.sessionId ?? null;
      const evictedBucket = bySession.get(evictedKey);
      if (evictedBucket) {
        evictedBucket.shift();
        if (evictedBucket.size === 0) bySession.delete(evictedKey);
      }
    }
    bucketFor(item.sessionId ?? null).push(item);
  };

  const notify = (item: StreamItem): void => {
    for (const sub of subscribers) {
      if (sub.finished || !matches(item, sub.filter)) continue;
      if (!Queue.offerUnsafe(sub.queue, item)) {
        const dropped = Queue.takeUnsafe(sub.queue);
        if (dropped !== undefined && Exit.isSuccess(dropped)) {
          if (sub.droppedCount === 0) sub.droppedFrom = dropped.value.seq;
          sub.droppedCount += 1;
        }
        Queue.offerUnsafe(sub.queue, item);
      }
      const wake = sub.wake;
      sub.wake = null;
      wake?.();
    }
  };

  const record = (item: StreamItem): StreamItem => {
    retain(item);
    opts.onItem?.(item);
    notify(item);
    return item;
  };

  const historyItems = (filter: EventFilter | undefined): StreamItem[] => {
    if (filter?.sessionId) {
      const bucket = bySession.get(filter.sessionId);
      if (!bucket) return [];
      const start = filter.since !== undefined ? firstIndexAfter(bucket, filter.since) : 0;
      return collectMatching(bucket, filter, start);
    }
    const start = filter?.since !== undefined ? firstIndexAfter(log, filter.since) : 0;
    return collectMatching(log, filter, start);
  };

  const bus: Bus = {
    publishAgent(input) {
      seq += 1;
      return record({
        stream: 'agent',
        seq,
        at: now(),
        sessionId: input.sessionId,
        adapterId: input.adapterId,
        parentSessionId: input.parentSessionId,
        ...(input.turnId ? { turnId: input.turnId } : {}),
        event: input.event,
      });
    },

    publishRuntime(event, sessionId) {
      seq += 1;
      return record({ stream: 'runtime', seq, at: now(), sessionId, event });
    },

    async *subscribe(filter) {
      const sub: Subscriber = {
        filter,
        queue: Effect.runSync(Queue.bounded<StreamItem>(subscriberLimit)),
        droppedFrom: 0,
        droppedCount: 0,
        wake: null,
        finished: false,
      };
      subscribers.add(sub);
      try {
        while (true) {
          const polled = Effect.runSync(Queue.poll(sub.queue));
          if (Option.isNone(polled)) {
            if (sub.finished) return;
            await new Promise<void>((resolve) => {
              sub.wake = resolve;
            });
            continue;
          }
          const item = polled.value;
          // Surface the gap exactly once, before the items that survived it.
          if (!isLagged(item) && sub.droppedCount > 0) {
            const notice: StreamItem = {
              stream: 'runtime',
              seq: Math.max(0, sub.droppedFrom - 1),
              at: now(),
              sessionId: null,
              event: {
                type: 'stream.lagged',
                fromSeq: sub.droppedFrom,
                toSeq: sub.droppedFrom + sub.droppedCount,
                missed: sub.droppedCount,
              },
            };
            sub.droppedCount = 0;
            sub.droppedFrom = 0;
            yield notice;
          }
          yield item;
        }
      } finally {
        sub.finished = true;
        subscribers.delete(sub);
      }
    },

    items: () => log.toArray(),
    itemsFor: (sessionId) => bySession.get(sessionId)?.toArray() ?? [],
    seed(items) {
      for (const item of items) {
        retain(item);
        if (item.seq > seq) seq = item.seq;
      }
    },
    history: (filter) => historyItems(filter),
    agentHistory(filter) {
      const out: DirijenEvent[] = [];
      for (const item of historyItems(filter)) {
        const flat = toDirijenEvent(item);
        if (flat) out.push(flat);
      }
      return out;
    },
    oldestRetained(sessionId) {
      return sessionId === undefined ? log.at(0) : bySession.get(sessionId)?.at(0);
    },
    lastSeq: () => seq,
    lastSeqFor: (sessionId) => bySession.get(sessionId)?.at(-1)?.seq ?? 0,
    subscriberCount: () => subscribers.size,
    close() {
      for (const sub of subscribers) {
        sub.finished = true;
        const wake = sub.wake;
        sub.wake = null;
        wake?.();
      }
      subscribers.clear();
    },
  };

  return bus;
}
