import type { Message } from '@dirijen/web-sdk';

/**
 * Measured bidirectional windowing for long transcripts (roadmap 1.4.1),
 * behind a small adapter port so the view stays a thin interpreter:
 *
 * - `computeWindow` is pure (offsets/clamping only, no DOM) and unit-tested.
 * - `VirtualTranscriptAdapter.heightFor` resolves a message's effective
 *   height: the measured height from the `Map<message.id, height>` cache
 *   when the row has been mounted before, otherwise a blocks-based estimate
 *   refined by measurement on mount.
 * - The view only engages this adapter for lists longer than
 *   `VIRTUAL_TRANSCRIPT_THRESHOLD`; shorter lists keep the previous
 *   `visibleLimit` behaviour verbatim (see transcript-view.tsx). The
 *   threshold sits at 150 so the 250-message benchmark scenario (and any
 *   list well past the non-virtual 60-row `visibleLimit`) is windowed:
 *   the virtual branches for bottom-pinning, scroll-to-message,
 *   "show earlier" and older-page prepends are size-independent and are
 *   already exercised above the old 300-row threshold.
 *
 * Effective heights include the fixed row gap (`ROW_GAP_PX`, the view's
 * `mb-6` on each virtual row wrapper), so spacer math is exact sum
 * arithmetic: top spacer = sum of heights before the window, bottom spacer
 * = sum after it.
 */

/** Lists at or below this length render every (non-hidden) row, as before. */
export const VIRTUAL_TRANSCRIPT_THRESHOLD = 50;
/** Rows mounted beyond each viewport edge. */
export const VIRTUAL_TRANSCRIPT_OVERSCAN = 8;
/** Gap carried by every virtual row wrapper (`mb-6`). */
export const ROW_GAP_PX = 24;

const FALLBACK_VIEWPORT_HEIGHT_PX = 600;
const MIN_MESSAGE_HEIGHT_PX = 56;
const MAX_MESSAGE_HEIGHT_PX = 1600;
const CHARS_PER_LINE = 85;
const TEXT_LINE_PX = 21;

export interface ComputeWindowInput {
  readonly count: number;
  /** Effective per-message heights (measured or estimated, gap included), aligned by index. */
  readonly heights: readonly number[];
  /**
   * Scroll position relative to the first row's content top. Clamped into
   * `[0, total - viewport]`; `Number.POSITIVE_INFINITY` anchors to the tail
   * (bottom-pinned streaming).
   */
  readonly scrollTop: number;
  readonly viewportHeight: number;
  readonly overscan?: number | undefined;
  /** Force this index into the mounted range (scroll-to-message jumps). */
  readonly focusIndex?: number | undefined;
  /** Lowest index allowed to mount ("show earlier" expansion floor). */
  readonly startFloor?: number | undefined;
}

export interface VirtualWindow {
  /** First mounted index. */
  readonly startIndex: number;
  /** One past the last mounted index. */
  readonly endIndex: number;
  readonly topSpacerPx: number;
  readonly bottomSpacerPx: number;
  readonly totalHeightPx: number;
}

/** The adapter port the transcript view depends on (swappable height source). */
export interface VirtualTranscriptAdapter {
  /** Effective height incl. row gap: measured cache first, else estimate. */
  heightFor(message: Message): number;
  /** Record a measured content height (gap excluded; the adapter adds it). */
  recordMeasured(messageId: string, contentHeightPx: number): boolean;
  measuredHeight(messageId: string): number | undefined;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function saneHeight(value: number | undefined): number {
  return value !== undefined && Number.isFinite(value) && value > 0 ? value : MIN_MESSAGE_HEIGHT_PX;
}

/**
 * Cumulative offsets for `count` rows: `offsets[i]` is the content-top of
 * row i, last entry is the total. Missing/invalid heights pad with the
 * minimum so the array is always aligned.
 */
export function prefixOffsets(heights: readonly number[], count = heights.length): number[] {
  const total = Math.max(0, Math.trunc(count));
  const offsets = new Array<number>(total + 1);
  offsets[0] = 0;
  for (let i = 0; i < total; i += 1) {
    offsets[i + 1] = (offsets[i] as number) + saneHeight(heights[i]);
  }
  return offsets;
}

/** Content-top offset of `index` (0 for the first row / empty list). */
export function offsetForIndex(heights: readonly number[], index: number): number {
  if (heights.length === 0 || index <= 0) return 0;
  const clamped = Math.min(Math.trunc(index), heights.length);
  let sum = 0;
  for (let i = 0; i < clamped; i += 1) sum += saneHeight(heights[i]);
  return sum;
}

function indexAtOffsetViaPrefixes(offsets: readonly number[], target: number, count: number): number {
  let lo = 0;
  let hi = count - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if ((offsets[mid] as number) <= target) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/** Index of the row whose span contains `offset` (clamped to the last row). */
export function indexAtOffset(heights: readonly number[], offset: number): number {
  const count = heights.length;
  if (count === 0) return 0;
  const target = Number.isFinite(offset) ? Math.max(0, offset) : Number.POSITIVE_INFINITY;
  return indexAtOffsetViaPrefixes(prefixOffsets(heights), target, count);
}

function estimatedLines(text: string): number {
  if (text.length === 0) return 0;
  let lines = 0;
  for (const segment of text.split('\n')) {
    lines += Math.max(1, Math.ceil(segment.length / CHARS_PER_LINE));
  }
  return lines;
}

function estimateBlockHeight(block: Message['blocks'][number]): number {
  switch (block.type) {
    case 'text':
    case 'thinking':
      return estimatedLines(block.text) * TEXT_LINE_PX + 6;
    case 'tool_call':
      return 64 + Math.min(480, estimatedLines(block.output ?? '') * 18);
    case 'diff':
      return 72 + Math.min(640, estimatedLines(block.unified ?? '') * 18);
    case 'task':
      return 56 + Math.min(480, estimatedLines(block.output ?? '') * 18);
    case 'plan':
      return 36 + block.steps.length * 20;
    case 'attention':
      return 88 + Math.min(320, estimatedLines(block.detail ?? '') * TEXT_LINE_PX);
    case 'notice':
    case 'error':
      return 40 + estimatedLines(block.message) * TEXT_LINE_PX;
    case 'retry':
      return 40 + estimatedLines(block.reason) * TEXT_LINE_PX;
    case 'usage':
    case 'compaction':
    case 'subagent':
      return 40;
    default:
      return 48;
  }
}

/**
 * Blocks-based height estimate for a never-mounted message: content height
 * only (no row gap), clamped to a sane band. Refined by real measurement
 * once the row mounts (`VirtualTranscriptAdapter.recordMeasured`).
 */
export function estimateMessageHeight(message: Message): number {
  let height = message.role === 'user' ? 36 : 16;
  height += (message.attachments?.length ?? 0) * 76;
  for (const block of message.blocks) {
    height += estimateBlockHeight(block);
  }
  if (message.blocks.length === 0) height += 32;
  return clamp(height, MIN_MESSAGE_HEIGHT_PX, MAX_MESSAGE_HEIGHT_PX);
}

/**
 * Create the adapter over a caller-owned measured-height cache
 * (`Map<message.id, contentHeightPx>`), so the view can keep the cache in a
 * ref and feed it to `ResizeObserver` bookkeeping across renders.
 */
export function createVirtualTranscriptAdapter(
  measuredHeights: Map<string, number>,
): VirtualTranscriptAdapter {
  return {
    heightFor(message: Message): number {
      const measured = measuredHeights.get(message.id);
      const content =
        measured !== undefined && Number.isFinite(measured) && measured > 0
          ? measured
          : estimateMessageHeight(message);
      return content + ROW_GAP_PX;
    },
    recordMeasured(messageId: string, contentHeightPx: number): boolean {
      if (!Number.isFinite(contentHeightPx) || contentHeightPx <= 0) return false;
      const prev = measuredHeights.get(messageId);
      if (prev !== undefined && Math.abs(prev - contentHeightPx) <= 2) return false;
      measuredHeights.set(messageId, contentHeightPx);
      return true;
    },
    measuredHeight(messageId: string): number | undefined {
      return measuredHeights.get(messageId);
    },
  };
}

/**
 * Pure window computation: which slice `[startIndex, endIndex)` to mount for
 * a scroll position, plus spacer heights that keep the scrollbar geometry
 * of the full list. `focusIndex` (scroll-to-message) and `startFloor`
 * ("show earlier") only widen the range; the scroll position itself is
 * never adjusted here — the caller compensates `scrollTop` when prepending.
 */
export function computeWindow(input: ComputeWindowInput): VirtualWindow {
  const count = Math.max(0, Math.trunc(input.count));
  if (count === 0) {
    return { startIndex: 0, endIndex: 0, topSpacerPx: 0, bottomSpacerPx: 0, totalHeightPx: 0 };
  }
  return computeWindowWithOffsets(input, prefixOffsets(input.heights, count));
}

/**
 * `computeWindow` over caller-supplied prefix offsets (see `prefixOffsets`).
 * Offsets built for a different `count` (length mismatch) are ignored and
 * rebuilt from `input.heights`, so a stale cache can never skew geometry;
 * offsets of the right length are trusted as-is — they must have been built
 * from the same heights the caller passes in `input`.
 */
export function computeWindowWithOffsets(
  input: ComputeWindowInput,
  offsets: readonly number[],
): VirtualWindow {
  const count = Math.max(0, Math.trunc(input.count));
  if (count === 0) {
    return { startIndex: 0, endIndex: 0, topSpacerPx: 0, bottomSpacerPx: 0, totalHeightPx: 0 };
  }
  const overscan = Math.max(0, Math.trunc(input.overscan ?? VIRTUAL_TRANSCRIPT_OVERSCAN));
  const viewportHeight =
    Number.isFinite(input.viewportHeight) && input.viewportHeight > 0
      ? input.viewportHeight
      : FALLBACK_VIEWPORT_HEIGHT_PX;

  const usableOffsets = offsets.length === count + 1 ? offsets : prefixOffsets(input.heights, count);
  const totalHeightPx = usableOffsets[usableOffsets.length - 1] as number;
  const offsetOf = (index: number): number => usableOffsets[clamp(index, 0, count)] as number;

  const maxScrollTop = Math.max(0, totalHeightPx - viewportHeight);
  const scrollTop = clamp(Number.isFinite(input.scrollTop) ? input.scrollTop : maxScrollTop, 0, maxScrollTop);

  // A focus jump re-centres the window on its target instead of unioning
  // with the old scroll window (which could mount everything in between).
  const focus =
    input.focusIndex !== undefined ? clamp(Math.trunc(input.focusIndex), 0, count - 1) : undefined;
  const firstVisible =
    focus !== undefined ? focus : indexAtOffsetViaPrefixes(usableOffsets, scrollTop, count);
  const viewportBottom =
    focus !== undefined
      ? Math.min(totalHeightPx, offsetOf(focus) + viewportHeight - 1)
      : Math.min(totalHeightPx, scrollTop + viewportHeight - 1);
  const lastVisible = indexAtOffsetViaPrefixes(usableOffsets, Math.max(0, viewportBottom), count);

  let startIndex = Math.max(0, firstVisible - overscan);
  let endIndex = Math.min(count, lastVisible + 1 + overscan);

  if (focus !== undefined) {
    startIndex = Math.min(startIndex, Math.max(0, focus - overscan));
    endIndex = Math.max(endIndex, Math.min(count, focus + 1 + overscan));
  }

  if (input.startFloor !== undefined) {
    startIndex = Math.min(startIndex, clamp(Math.trunc(input.startFloor), 0, count));
  }
  if (endIndex <= startIndex) endIndex = Math.min(count, startIndex + 1);

  return {
    startIndex,
    endIndex,
    topSpacerPx: offsetOf(startIndex),
    bottomSpacerPx: Math.max(0, totalHeightPx - offsetOf(endIndex)),
    totalHeightPx,
  };
}

/**
 * A stateful `computeWindow` that reuses prefix offsets across calls.
 *
 * Cache key is the (`heights` array identity, `count`) pair: repeated
 * computes with the same array object are O(log n) binary searches with no
 * O(n) allocation, while passing a *new* array (even with equal contents)
 * rebuilds the offsets exactly once. Callers must therefore never mutate a
 * heights array in place while handing the same reference to a computer —
 * supply a fresh array when any height changes. The transcript view upholds
 * this by construction: its effective-heights array is rebuilt by `useMemo`
 * whenever the message list or the measured-height cache changes, but is a
 * stable reference across the many scroll events of one render cycle, which
 * is exactly the window the cache serves.
 */
export interface WindowComputer {
  compute(input: ComputeWindowInput): VirtualWindow;
  /** How many times prefix offsets have been (re)built — churn observability for tests/bench. */
  readonly prefixBuildCount: number;
}

/** Create a `WindowComputer`, optionally primed with the first heights array. */
export function createWindowComputer(initialHeights?: readonly number[]): WindowComputer {
  let cachedHeights: readonly number[] | undefined = initialHeights;
  let cachedCount = initialHeights === undefined ? -1 : initialHeights.length;
  let cachedOffsets: readonly number[] | undefined;
  let prefixBuildCount = 0;
  return {
    get prefixBuildCount(): number {
      return prefixBuildCount;
    },
    compute(input: ComputeWindowInput): VirtualWindow {
      const count = Math.max(0, Math.trunc(input.count));
      if (cachedOffsets === undefined || cachedHeights !== input.heights || cachedCount !== count) {
        cachedOffsets = prefixOffsets(input.heights, count);
        cachedHeights = input.heights;
        cachedCount = count;
        prefixBuildCount += 1;
      }
      return computeWindowWithOffsets(input, cachedOffsets);
    },
  };
}
