// The compact-viewport rule for the shell, copied from the reference UI's
// `core/shared/responsive.ts` and kept pure so it is testable without a DOM.
//
// CSS cannot import TypeScript, so the matching media-query literals live in
// `styles/globals.css` (`--breakpoint-compact: 721px`, `--breakpoint-wide: 900px`)
// and `compact`/`wide` custom variants. This module is the single source the
// shell asks before it decides panel-vs-drawer; the CSS variants only style what
// the shell has already decided.

/** Width at or below which docked panels become overlay drawers (matches `--breakpoint-compact`). */
export const COMPACT_VIEWPORT_WIDTH = 720;

/** Width at or above which tablet/desktop composer behaviors activate. */
export const TABLET_VIEWPORT_WIDTH = 768;

/** Width at or above which wide layout refinements activate (matches `--breakpoint-wide`). */
export const WIDE_VIEWPORT_WIDTH = 900;

/** Minimum width where sidebar and wide inspector panel can coexist without crowding the thread. */
export const SPLIT_PANEL_VIEWPORT_WIDTH = 1040;

/** A short landscape window (a phone turned sideways) is compact regardless of width. */
export const SHORT_LANDSCAPE_HEIGHT = 500;

export type ViewportOrientation = 'portrait' | 'landscape';

/** Matches `@custom-variant touch-or-compact` in `styles/globals.css`. */
export const TOUCH_OR_COMPACT_MEDIA_QUERY = `(pointer: coarse), (max-width: ${COMPACT_VIEWPORT_WIDTH}px), (max-height: ${SHORT_LANDSCAPE_HEIGHT}px) and (orientation: landscape)`;

/** SSR-safe `window.innerWidth` reader. */
export function getViewportWidth(fallback = 0): number {
  return typeof window !== 'undefined' ? window.innerWidth : fallback;
}

/** SSR-safe `window.matchMedia(query).matches` helper. */
export function matchesMediaQuery(query: string, fallback = false): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return fallback;
  return window.matchMedia(query).matches;
}

/** `true` when the primary pointer is coarse (touchscreen). */
export function isCoarsePointer(): boolean {
  return matchesMediaQuery('(pointer: coarse)');
}

/** `true` when viewport width is at least `minWidth` px (SSR-safe). */
export function isViewportAtLeast(minWidth: number): boolean {
  if (typeof window === 'undefined') return false;
  if (typeof window.matchMedia === 'function') {
    return window.matchMedia(`(min-width: ${minWidth}px)`).matches;
  }
  return window.innerWidth >= minWidth;
}

/** `true` when viewport width is strictly below `maxWidth` px (SSR-safe). */
export function isViewportBelow(maxWidth: number): boolean {
  return typeof window !== 'undefined' && window.innerWidth < maxWidth;
}

/** `true` when viewport width meets `--breakpoint-wide` (>= 900px). */
export function isWideViewport(width = getViewportWidth()): boolean {
  return width >= WIDE_VIEWPORT_WIDTH;
}

/** Compact viewports use overlay drawers instead of docked resizable panels. */
export function isCompactViewport(width: number, height: number, orientation: ViewportOrientation): boolean {
  return width <= COMPACT_VIEWPORT_WIDTH || (orientation === 'landscape' && height <= SHORT_LANDSCAPE_HEIGHT);
}

/**
 * Determine whether pressing Enter in a multi-line prompt textarea should submit.
 * On mobile/touch/compact viewports, plain Enter inserts a newline (like native
 * mobile messaging/AI apps) while Cmd/Ctrl+Enter still submits if a hardware keyboard is used.
 */
export function shouldSubmitPromptOnEnter(
  event: {
    key: string;
    shiftKey: boolean;
    metaKey: boolean;
    ctrlKey: boolean;
    isComposing?: boolean | undefined;
  },
  touchOrCompact: boolean,
): boolean {
  if (event.key !== 'Enter' || event.isComposing === true) return false;
  if (event.metaKey || event.ctrlKey) return true;
  if (touchOrCompact) return false;
  return !event.shiftKey;
}
