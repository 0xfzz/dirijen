// The compact-viewport rule for the shell, copied from the reference UI's
// `core/shared/responsive.ts` and kept pure so it is testable without a DOM.
//
// CSS cannot import TypeScript, so the matching token/media-query literals live
// in `ui/styles/plugin-tokens.css` (and host `styles/globals.css`) —
// `--breakpoint-compact: 1024px`, `--breakpoint-wide: 900px`, and the
// `compact`/`wide`/`touch-or-compact` custom variants. `test/ui-token-parity.test.ts`
// fails if these TypeScript constants and the CSS literals drift apart.
// `TABLET_VIEWPORT_WIDTH` and `SPLIT_PANEL_VIEWPORT_WIDTH` are JS-only layout
// thresholds with no corresponding Tailwind token.

import {
  COMPACT_VIEWPORT_WIDTH,
  SHELL_DOCKED_SIDEBAR_MIN_WIDTH,
  SHORT_LANDSCAPE_HEIGHT,
  SPLIT_PANEL_VIEWPORT_WIDTH,
  TABLET_VIEWPORT_WIDTH,
  WIDE_VIEWPORT_WIDTH,
} from './client-config.ts';

export {
  COMPACT_VIEWPORT_WIDTH,
  COORDINATION_TABLE_MIN_WIDTH,
  INSPECTOR_SPLIT_MIN_WIDTH,
  SHELL_DOCKED_SIDEBAR_MIN_WIDTH,
  SHORT_LANDSCAPE_HEIGHT,
  SPLIT_PANEL_VIEWPORT_WIDTH,
  TABLET_VIEWPORT_WIDTH,
  WIDE_VIEWPORT_WIDTH,
} from './client-config.ts';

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
 * How the three-region shell presents its side panels. Width decides how many
 * columns fit; the pointer decides whether a narrow desktop window may keep the
 * sidebar docked (44px touch controls do not fit a 240px column).
 */
export type ShellMode = 'regular' | 'medium-docked' | 'medium' | 'compact';

export type ShellSidePresentation = 'docked' | 'overlay';

export interface ShellModeSpec {
  readonly sidebar: ShellSidePresentation;
  readonly inspector: ShellSidePresentation;
}

export const SHELL_MODE_SPECS: Readonly<Record<ShellMode, ShellModeSpec>> = {
  regular: { sidebar: 'docked', inspector: 'docked' },
  'medium-docked': { sidebar: 'docked', inspector: 'overlay' },
  medium: { sidebar: 'overlay', inspector: 'overlay' },
  compact: { sidebar: 'overlay', inspector: 'overlay' },
};

export interface ShellViewport {
  readonly width: number;
  readonly height: number;
  readonly coarsePointer: boolean;
}

export function resolveShellMode({ width, height, coarsePointer }: ShellViewport): ShellMode {
  if (width < TABLET_VIEWPORT_WIDTH || (width > height && height <= SHORT_LANDSCAPE_HEIGHT)) return 'compact';
  if (width >= SPLIT_PANEL_VIEWPORT_WIDTH) return 'regular';
  if (!coarsePointer && width >= SHELL_DOCKED_SIDEBAR_MIN_WIDTH) return 'medium-docked';
  return 'medium';
}

/** A phone held upright raises the inspector from the bottom; every other overlay slides in from the right. */
export function inspectorOverlaySide(mode: ShellMode, width: number, height: number): 'bottom' | 'right' {
  return mode === 'compact' && height >= width ? 'bottom' : 'right';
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
