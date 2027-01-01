import {
  COORDINATION_TABLE_MIN_WIDTH,
  getViewportWidth,
  SPLIT_PANEL_VIEWPORT_WIDTH,
  WIDE_VIEWPORT_WIDTH,
} from '@dirijen/web-sdk/client/runtime/responsive';
import {
  canShowSidebarAndWideInspectorWidth,
  INSPECTOR_SPLIT_MIN_WIDTH,
  isDesktopViewportWidth as isDesktopWidth,
  isWideViewportWidth,
} from './viewport-breakpoints.ts';

/** Matches `--breakpoint-wide: 900px` in `styles/globals.css`. */
export { WIDE_VIEWPORT_WIDTH };

/** Minimum viewport width to keep both the sidebar and a wide inspector open side-by-side. */
export const SIDEBAR_WIDE_INSPECTOR_MIN_WIDTH = SPLIT_PANEL_VIEWPORT_WIDTH;

/** Minimum container width for the coordination run table. */
/** Minimum inspector container width for Files/Git to show the rail beside its preview. */
export { COORDINATION_TABLE_MIN_WIDTH, INSPECTOR_SPLIT_MIN_WIDTH };

/** `true` when the viewport is at or above `--breakpoint-wide`. */
export function isWideViewport(): boolean {
  return isWideViewportWidth(getViewportWidth());
}

/** `true` when the viewport is wide enough for both sidebar and wide split panels. */
export function canShowSidebarAndWideInspector(): boolean {
  return canShowSidebarAndWideInspectorWidth(getViewportWidth());
}

/** `true` when the viewport is strictly wider than compact mobile width. */
export function isDesktopViewportWidth(): boolean {
  return isDesktopWidth(getViewportWidth());
}
