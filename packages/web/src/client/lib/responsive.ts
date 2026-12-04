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

/** A short landscape window (a phone turned sideways) is compact regardless of width. */
export const SHORT_LANDSCAPE_HEIGHT = 500;

export type ViewportOrientation = 'portrait' | 'landscape';

/** Matches `@custom-variant touch-or-compact` in `styles/globals.css`. */
export const TOUCH_OR_COMPACT_MEDIA_QUERY = `(pointer: coarse), (max-width: ${COMPACT_VIEWPORT_WIDTH}px), (max-height: ${SHORT_LANDSCAPE_HEIGHT}px) and (orientation: landscape)`;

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
