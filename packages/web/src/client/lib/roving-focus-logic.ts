/**
 * Pure roving-tabindex index math for `lib/roving-focus.ts`.
 *
 * ArrowDown/ArrowUp wrap, Home/End clamp; the focused item alone gets tabIndex 0.
 */
export type RovingKey = 'ArrowDown' | 'ArrowUp' | 'Home' | 'End';

/** Next roving index for a handled key, or null when the key is not ours/empty list. */
export function nextRovingIndex(itemCount: number, currentIndex: number, key: string): number | null {
  if (key !== 'ArrowDown' && key !== 'ArrowUp' && key !== 'Home' && key !== 'End') return null;
  if (itemCount <= 0) return null;
  if (key === 'ArrowDown') return currentIndex < 0 ? 0 : (currentIndex + 1) % itemCount;
  if (key === 'ArrowUp') return currentIndex <= 0 ? itemCount - 1 : currentIndex - 1;
  if (key === 'Home') return 0;
  return itemCount - 1;
}

/** Tab indexes for all items with exactly one roving stop at `activeIndex`. */
export function rovingTabIndexes(itemCount: number, activeIndex: number): number[] {
  const out: number[] = [];
  for (let i = 0; i < itemCount; i += 1) {
    out.push(i === activeIndex ? 0 : -1);
  }
  return out;
}
