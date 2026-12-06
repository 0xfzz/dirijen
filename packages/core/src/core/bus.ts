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
 */
import type { AgentEvent, DirijenEvent, EventFilter, RuntimeEvent, StreamItem } from '../contract/events.ts';
import { toDirijenEvent } from '../contract/events.ts';
import { DEFAULT_HISTORY_LIMIT } from './defaults.ts';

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
  lastSeq(): number;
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

export function createBus(opts: BusOptions = {}): Bus {
  const historyLimit = opts.historyLimit ?? DEFAULT_HISTORY_LIMIT;
  const subscriberLimit = opts.subscriberLimit ?? 2_000;
  const now = opts.now ?? Date.now;

  const log: StreamItem[] = [];
  let seq = 0;

  interface Subscriber {
    filter: EventFilter | undefined;
    queue: StreamItem[];
    droppedFrom: number;
    droppedCount: number;
    wake: (() => void) | null;
    finished: boolean;
  }

  const subscribers = new Set<Subscriber>();

  const record = (item: StreamItem): StreamItem => {
    log.push(item);
    if (log.length > historyLimit) log.splice(0, log.length - historyLimit);
    opts.onItem?.(item);
    for (const sub of subscribers) {
      if (sub.finished || !matches(item, sub.filter)) continue;
      if (sub.queue.length >= subscriberLimit) {
        const dropped = sub.queue.shift();
        if (dropped) {
          if (sub.droppedCount === 0) sub.droppedFrom = dropped.seq;
          sub.droppedCount += 1;
        }
      }
      sub.queue.push(item);
      const wake = sub.wake;
      sub.wake = null;
      wake?.();
    }
    return item;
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
        queue: [],
        droppedFrom: 0,
        droppedCount: 0,
        wake: null,
        finished: false,
      };
      subscribers.add(sub);
      try {
        while (true) {
          if (sub.queue.length === 0) {
            if (sub.finished) return;
            await new Promise<void>((resolve) => {
              sub.wake = resolve;
            });
            continue;
          }
          const item = sub.queue.shift();
          if (!item) continue;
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

    items: () => log,
    itemsFor: (sessionId) => log.filter((i) => i.sessionId === sessionId),
    seed(items) {
      for (const item of items) {
        log.push(item);
        if (item.seq > seq) seq = item.seq;
      }
      if (log.length > historyLimit) log.splice(0, log.length - historyLimit);
    },
    history: (filter) => log.filter((item) => matches(item, filter)),
    agentHistory(filter) {
      const out: DirijenEvent[] = [];
      for (const item of log) {
        if (!matches(item, filter)) continue;
        const flat = toDirijenEvent(item);
        if (flat) out.push(flat);
      }
      return out;
    },
    lastSeq: () => seq,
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
