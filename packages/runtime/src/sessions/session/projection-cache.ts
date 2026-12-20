/**
 * LRU cache of incremental transcript projectors for one runtime bus.
 */
import type { Message, MessageOpts, StreamItem } from '@dirijen/protocol';
import type { Bus } from '../../bus.ts';
import { MAX_CACHED_PROJECTORS } from '../../defaults.ts';
import { createProjector, type Projector, project } from '../../transcript.ts';

export interface ProjectionCache {
  projectedMessages(id: string, messageOpts: MessageOpts): Message[];
  delete(id: string): void;
  clear(): void;
}

export function createProjectionCache(bus: Bus): ProjectionCache {
  /**
   * Incremental transcript cache: one projector per session, advanced only by
   * the items newer than what it has already applied. Reads with
   * `afterSeq`/`beforeSeq` filter items *before* applying them, which a cached
   * projector cannot reproduce, so those stay on the cold `project()` path.
   * `roles`/`limit` are post-projection selections and ride the cache.
   */
  interface CachedProjector {
    projector: Projector;
    /** `seq` of the oldest retained item when the projector was (re)built. */
    firstSeq: number;
  }

  const projectorCache = new Map<string, CachedProjector>();

  const rememberProjector = (id: string, entry: CachedProjector): CachedProjector => {
    // Re-insert so Map iteration order is least- to most-recently used.
    projectorCache.delete(id);
    projectorCache.set(id, entry);
    while (projectorCache.size > MAX_CACHED_PROJECTORS) {
      const oldest = projectorCache.keys().next().value;
      if (oldest === undefined) break;
      projectorCache.delete(oldest);
    }
    return entry;
  };

  const coldProjector = (id: string, items: readonly StreamItem[]): CachedProjector => {
    const projector = createProjector();
    for (const item of items) projector.apply(item);
    return rememberProjector(id, { projector, firstSeq: items[0]?.seq ?? 0 });
  };

  /** First index in a `seq`-ordered list whose `seq` is strictly greater than `seq`. */
  const firstIndexAfterSeq = (items: readonly StreamItem[], seq: number): number => {
    let lo = 0;
    let hi = items.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if ((items[mid]?.seq ?? 0) <= seq) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  };

  const projectedMessages = (id: string, messageOpts: MessageOpts): Message[] => {
    const items = bus.itemsFor(id);
    if (messageOpts.afterSeq !== undefined || messageOpts.beforeSeq !== undefined) {
      return project(items, messageOpts);
    }
    const cached = projectorCache.get(id);
    if (!cached) {
      return coldProjector(id, items).projector.messages(messageOpts);
    }
    const firstSeq = items[0]?.seq;
    const tailSeq = items.at(-1)?.seq;
    // The retained window moved under the cache (head evicted — or the bucket
    // emptied entirely, or rewound past what the projector applied): rebuild.
    if (firstSeq === undefined || firstSeq !== cached.firstSeq || (tailSeq ?? 0) < cached.projector.lastSeq) {
      return coldProjector(id, items).projector.messages(messageOpts);
    }
    // Advance only past the cached point; move the entry to most-recently-used.
    projectorCache.delete(id);
    projectorCache.set(id, cached);
    for (let i = firstIndexAfterSeq(items, cached.projector.lastSeq); i < items.length; i += 1) {
      const item = items[i];
      if (item) cached.projector.apply(item);
    }
    return cached.projector.messages(messageOpts);
  };

  return {
    projectedMessages,
    delete: (id) => {
      projectorCache.delete(id);
    },
    clear: () => {
      projectorCache.clear();
    },
  };
}
