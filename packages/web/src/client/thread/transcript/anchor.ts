/**
 * Pure transcript scroll-anchor selection and restoration math extracted from
 * `use-transcript-virtual-effects.ts`. DOM hooks gather rects/ids and apply
 * the returned plan; the decisions live here so they can be modeled directly.
 */
import type { Message } from '@dirijen/web-sdk';
import { indexAtOffset, offsetForIndex } from '../virtual-transcript.ts';

export interface ScrollAnchorSnapshot {
  readonly id: string;
  /** Anchor row top relative to the scroller viewport when captured. */
  readonly viewOffset: number;
  /** Virtual fallback offset when the row is not mounted after a change. */
  readonly modelOffset?: number | undefined;
}

export interface AnchorRowRect {
  readonly id: string | undefined;
  readonly top: number;
  readonly bottom: number;
}

export interface CaptureAnchorInput {
  readonly rows: readonly AnchorRowRect[];
  readonly messages: readonly Message[];
  readonly effectiveHeights: readonly number[];
  readonly scrollerTop: number;
  readonly scrollerBottom: number;
  /** Null for the non-virtual transcript (no virtual body). */
  readonly bodyTop: number | null;
}

/** First row whose band intersects the scroller viewport. */
export function findViewportRow(
  rows: readonly AnchorRowRect[],
  scrollerTop: number,
  scrollerBottom: number,
): AnchorRowRect | undefined {
  for (const row of rows) {
    if (row.bottom <= scrollerTop + 0.5) continue;
    if (row.top >= scrollerBottom - 0.5) break;
    if (row.id === undefined) continue;
    return row;
  }
  return undefined;
}

/**
 * Capture the reader's anchor row: the first viewport-intersecting row, or a
 * model-derived fallback when the mounted window is stale (after a jump or
 * before prepend state commits). Non-virtual transcripts store only the view
 * offset; virtual transcripts also store an unclamped model offset.
 */
export function captureScrollAnchor(input: CaptureAnchorInput): ScrollAnchorSnapshot | null {
  const row = findViewportRow(input.rows, input.scrollerTop, input.scrollerBottom);
  if (input.bodyTop === null) {
    if (row?.id === undefined) return null;
    return { id: row.id, viewOffset: row.top - input.scrollerTop };
  }
  if (row !== undefined && row.id !== undefined) {
    const index = input.messages.findIndex((message) => message.id === row.id);
    if (index < 0) return null;
    return {
      id: row.id,
      viewOffset: row.top - input.scrollerTop,
      modelOffset: input.bodyTop - offsetForIndex(input.effectiveHeights, index),
    };
  }
  return captureAnchorFromModel({
    messages: input.messages,
    effectiveHeights: input.effectiveHeights,
    bodyTop: input.bodyTop,
  });
}

/** Derive the anchor from the virtual model when no mounted row intersects the viewport. */
export function captureAnchorFromModel(input: {
  readonly messages: readonly Message[];
  readonly effectiveHeights: readonly number[];
  readonly bodyTop: number;
}): ScrollAnchorSnapshot | null {
  const index = Math.min(
    input.messages.length - 1,
    indexAtOffset(input.effectiveHeights, Math.max(0, input.bodyTop)),
  );
  const offset = offsetForIndex(input.effectiveHeights, index);
  const id = input.messages[index]?.id;
  if (id === undefined) return null;
  return {
    id,
    viewOffset: offset - input.bodyTop,
    modelOffset: input.bodyTop - offset,
  };
}

export interface AnchorSuppressionInput {
  readonly autoFollow: boolean;
  readonly jumping: boolean;
  readonly pendingExpandHeight: boolean;
  readonly pendingFocusMessageId: boolean;
  readonly pendingTaskJump: boolean;
  readonly virtualFocus: boolean;
  readonly suppressAnchor: boolean;
  readonly isVirtual: boolean;
  readonly wasVirtual: boolean;
}

/** Auto-follow, programmatic jumps/focus, expand, and first virtualization own the scroll position. */
export function shouldSuppressAnchor(input: AnchorSuppressionInput): boolean {
  return (
    input.autoFollow ||
    input.jumping ||
    input.pendingExpandHeight ||
    input.pendingFocusMessageId ||
    input.pendingTaskJump ||
    input.virtualFocus ||
    input.suppressAnchor ||
    (input.isVirtual && !input.wasVirtual)
  );
}

/** Number of messages prepended before the previously-first message (-1 when absent). */
export function prependedCount(messages: readonly Message[], previousFirstId: string | null): number {
  if (previousFirstId === null) return -1;
  return messages.findIndex((message) => message.id === previousFirstId);
}

export type AnchorRestorePlan =
  | {
      readonly kind: 'row';
      readonly delta: number;
      readonly sync: boolean;
      readonly after: 'sync' | 'capture';
    }
  | { readonly kind: 'model'; readonly delta: number }
  | { readonly kind: 'sync' }
  | { readonly kind: 'capture' };

export interface AnchorRestoreInput {
  readonly anchor: ScrollAnchorSnapshot | null;
  readonly messages: readonly Message[];
  readonly effectiveHeights: readonly number[];
  readonly scrollerTop: number;
  /** Top of the mounted row matching the anchor id, if present. */
  readonly rowTop: number | null;
  /** Model-coordinate offset of the viewport top from the virtual body origin; null when absent. */
  readonly bodyTop: number | null;
  readonly isVirtual: boolean;
  readonly prepended: number;
}

/**
 * Decide how to restore the captured reading row after a commit: correct a
 * mounted row's delta, use the unclamped model offset when the row is
 * unmounted, or recapture. Prepends are never revealed by jumping to the top;
 * the old reading row keeps its viewport offset while new content lands above.
 */
export function planAnchorRestore(input: AnchorRestoreInput): AnchorRestorePlan {
  const anchor = input.anchor;
  if (anchor === null) return { kind: 'capture' };
  const index = input.messages.findIndex((message) => message.id === anchor.id);
  if (index < 0) return { kind: 'capture' };

  if (input.rowTop !== null) {
    const delta = input.rowTop - input.scrollerTop - anchor.viewOffset;
    if (Math.abs(delta) > 0.5) {
      return {
        kind: 'row',
        delta,
        sync: input.isVirtual,
        after: input.isVirtual ? 'sync' : 'capture',
      };
    }
    return { kind: 'capture' };
  }

  if (input.isVirtual && anchor.modelOffset !== undefined && input.bodyTop !== null) {
    if (input.effectiveHeights.length >= input.messages.length) {
      const desired = offsetForIndex(input.effectiveHeights, index) + anchor.modelOffset;
      if (Math.abs(desired - input.bodyTop) > 0.5) {
        return { kind: 'model', delta: desired - input.bodyTop };
      }
      return { kind: 'sync' };
    }
  }
  return { kind: 'capture' };
}

/**
 * Bounded settle window after anchor correction: browser scroll events and
 * ResizeObserver measurement land asynchronously, and their side effects must
 * not unpin/trigger more loads while the reading row is being restored.
 */
export const ANCHOR_SETTLE_MAX_FRAMES = 4;
export const ANCHOR_SETTLE_EPSILON_PX = 0.5;

/**
 * Explicit older-history actions ("Load earlier messages" / "Show earlier
 * messages") move the viewport to reveal newly prepended/revealed rows instead
 * of preserving the old reading offset. The target row is placed below the top
 * edge so the tail of the newly loaded page is immediately visible above it.
 */
export type PrependRevealRequest =
  | { readonly kind: 'older'; readonly rowId: string }
  | { readonly kind: 'earlier'; readonly rowId: string };

export const REVEAL_VIEWPORT_FRACTION = 0.35;
export const REVEAL_MIN_TOP_PX = 24;
export const REVEAL_BOTTOM_RESERVE_PX = 120;

/** Viewport offset for the boundary row revealed by an explicit older action. */
export function revealRowViewOffset(viewportHeight: number): number {
  if (!Number.isFinite(viewportHeight) || viewportHeight <= 0) return REVEAL_MIN_TOP_PX;
  const scaled = Math.round(viewportHeight * REVEAL_VIEWPORT_FRACTION);
  const maxTop = Math.max(REVEAL_MIN_TOP_PX, viewportHeight - REVEAL_BOTTOM_RESERVE_PX);
  return Math.max(REVEAL_MIN_TOP_PX, Math.min(scaled, maxTop));
}

/** Lock the revealed boundary row in place across measurement/async layout settle. */
export function revealAnchorSnapshot(
  rowId: string,
  viewOffset: number,
  isVirtual: boolean,
): ScrollAnchorSnapshot {
  return isVirtual ? { id: rowId, viewOffset, modelOffset: -viewOffset } : { id: rowId, viewOffset };
}

/** Scroll position that centres a focus target in the viewport. */
export function focusSettleScrollTop(
  effectiveHeights: readonly number[],
  index: number,
  viewportHeight: number,
): number {
  return Math.max(0, offsetForIndex(effectiveHeights, index) - viewportHeight / 2);
}
