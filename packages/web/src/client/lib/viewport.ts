import {
  COMPACT_VIEWPORT_WIDTH,
  getViewportWidth,
  isWideViewport as isSdkWideViewport,
  SPLIT_PANEL_VIEWPORT_WIDTH,
  WIDE_VIEWPORT_WIDTH,
} from '@dirijen/web-sdk/client/runtime/responsive';

/** Matches `--breakpoint-wide: 900px` in `styles/globals.css`. */
export { WIDE_VIEWPORT_WIDTH };

/** Minimum viewport width to keep both the sidebar and a wide inspector open side-by-side. */
export const SIDEBAR_WIDE_INSPECTOR_MIN_WIDTH = SPLIT_PANEL_VIEWPORT_WIDTH;

/** Minimum inspector container width for Files/Git to show the rail beside its preview. */
export const INSPECTOR_SPLIT_MIN_WIDTH = 420;

/** `true` when the viewport is at or above `--breakpoint-wide`. */
export function isWideViewport(): boolean {
  return isSdkWideViewport();
}

/** `true` when the viewport is wide enough for both sidebar and wide split panels. */
export function canShowSidebarAndWideInspector(): boolean {
  return getViewportWidth() >= SIDEBAR_WIDE_INSPECTOR_MIN_WIDTH;
}

/** `true` when the viewport is strictly wider than compact mobile width. */
export function isDesktopViewportWidth(): boolean {
  return getViewportWidth() > COMPACT_VIEWPORT_WIDTH;
}
