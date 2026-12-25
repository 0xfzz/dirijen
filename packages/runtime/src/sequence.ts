/**
 * Shared binary search over `seq`-ordered sequences (arrays and ring buffers).
 */
export interface SeqIndexedSource<T extends { readonly seq: number }> {
  readonly length: number;
  at(index: number): T | undefined;
}

/** First index in a `seq`-ordered source whose `seq` is strictly greater than `since`. */
export function firstIndexAfterSeq<T extends { readonly seq: number }>(
  source: SeqIndexedSource<T>,
  since: number,
): number {
  let lo = 0;
  let hi = source.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    const item = source.at(mid);
    if (item !== undefined && item.seq <= since) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}
