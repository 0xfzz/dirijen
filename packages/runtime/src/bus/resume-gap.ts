import type { EventFilter, StreamItem } from '@dirijen/protocol';

/**
 * The `stream.lagged` notice owed to a consumer resuming from inside a range
 * that was compacted: its cursor no longer marks what it has seen, so it has to
 * reload. Empty when the resume point is exact.
 */
export function compactionGap(
  filter: EventFilter | undefined,
  compactedThrough: number,
  now: () => number,
): StreamItem[] {
  const since = filter?.since ?? 0;
  if (since <= 0 || since >= compactedThrough || filter?.types !== undefined) return [];
  return [
    {
      stream: 'runtime',
      seq: since,
      at: now(),
      sessionId: null,
      event: {
        type: 'stream.lagged',
        fromSeq: since + 1,
        toSeq: compactedThrough,
        missed: compactedThrough - since,
      },
    },
  ];
}
