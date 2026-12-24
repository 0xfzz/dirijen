/**
 * Pure visibility/scroll decisions for `files/use-virtual-code-window.ts`.
 *
 * Window geometry itself lives in `code-preview-perf.ts`; these helpers pick
 * the visible range between virtualized and wrapped-chunk modes and decide when
 * viewport/scroll metrics have changed enough to update.
 */
import {
  FALLBACK_VIEWPORT_HEIGHT_PX,
  LINE_HEIGHT_PX,
  type VirtualWindow,
  WRAPPED_WINDOW_CHUNK,
} from './code-preview-perf.ts';

export interface VisibleRange {
  readonly start: number;
  readonly end: number;
}

export function visibleCodeRange(
  virtualWindow: VirtualWindow | null,
  useWrappedChunk: boolean,
  wrappedOffset: number,
  lineCount: number,
): VisibleRange {
  if (virtualWindow !== null) {
    return { start: virtualWindow.startIndex, end: virtualWindow.endIndex };
  }
  if (useWrappedChunk) {
    return { start: wrappedOffset, end: Math.min(lineCount, wrappedOffset + WRAPPED_WINDOW_CHUNK) };
  }
  return { start: 0, end: lineCount };
}

/** Wrapped-chunk mode only mounts one chunk at a time; a line scrolls to its chunk start. */
export function wrappedOffsetForLine(lineNum: number): number {
  return Math.floor((lineNum - 1) / WRAPPED_WINDOW_CHUNK) * WRAPPED_WINDOW_CHUNK;
}

/** Fold the raw scroller height with the window cap and line-height floor. */
export function cappedViewportHeight(clientHeight: number, windowInnerHeight: number | undefined): number {
  const rawHeight = clientHeight || FALLBACK_VIEWPORT_HEIGHT_PX;
  const maxWin = (windowInnerHeight ?? rawHeight) || rawHeight;
  return Math.min(rawHeight, maxWin);
}

/** Re-render scroll metrics only when viewport changed by at least half a line. */
export function viewportHeightChanged(previousHeight: number, nextHeight: number): boolean {
  return Math.abs(nextHeight - previousHeight) >= LINE_HEIGHT_PX / 2;
}

/** Scroll metrics need updating when any window geometry field changed. */
export function virtualWindowChanged(previous: VirtualWindow | null, next: VirtualWindow): boolean {
  return (
    previous === null ||
    next.startIndex !== previous.startIndex ||
    next.endIndex !== previous.endIndex ||
    next.topSpacerPx !== previous.topSpacerPx ||
    next.bottomSpacerPx !== previous.bottomSpacerPx
  );
}
