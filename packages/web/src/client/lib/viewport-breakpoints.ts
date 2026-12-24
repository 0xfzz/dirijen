/**
 * Pure viewport breakpoint predicates for `lib/viewport.ts`.
 *
 * The production module passes the SDK's `window.innerWidth` reader into these;
 * keeping the width math pure lets boundary behavior be modeled.
 */
import {
  COMPACT_VIEWPORT_WIDTH,
  SPLIT_PANEL_VIEWPORT_WIDTH,
  WIDE_VIEWPORT_WIDTH,
} from '@dirijen/web-sdk/client/runtime/responsive';

export { WIDE_VIEWPORT_WIDTH };

/** Minimum inspector container width for Files/Git to show the rail beside its preview. */
export const INSPECTOR_SPLIT_MIN_WIDTH = 640;

/** `true` when the viewport width is at or above `--breakpoint-wide`. */
export function isWideViewportWidth(width: number): boolean {
  return width >= WIDE_VIEWPORT_WIDTH;
}

/** `true` when the viewport width is wide enough for both sidebar and wide split panels. */
export function canShowSidebarAndWideInspectorWidth(width: number): boolean {
  return width >= SPLIT_PANEL_VIEWPORT_WIDTH;
}

/** `true` when the viewport width is strictly wider than compact mobile width. */
export function isDesktopViewportWidth(width: number): boolean {
  return width > COMPACT_VIEWPORT_WIDTH;
}
