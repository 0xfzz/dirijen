import { useCallback, useSyncExternalStore } from 'react';
import {
  getViewportWidth,
  isCompactViewport,
  matchesMediaQuery,
  TOUCH_OR_COMPACT_MEDIA_QUERY,
  type ViewportOrientation,
} from '../runtime/responsive.ts';

// Browser edge for the shared compact-viewport decision. The policy itself is
// pure and lives in `runtime/responsive.ts`; this hook only observes the DOM, so
// the shell and the CSS variants can never disagree about the breakpoint.

function subscribe(onChange: () => void): () => void {
  if (typeof window === 'undefined') return () => {};
  const mql = window.matchMedia(TOUCH_OR_COMPACT_MEDIA_QUERY);
  mql.addEventListener('change', onChange);
  window.addEventListener('resize', onChange);
  window.addEventListener('orientationchange', onChange);
  return () => {
    mql.removeEventListener('change', onChange);
    window.removeEventListener('resize', onChange);
    window.removeEventListener('orientationchange', onChange);
  };
}

function subscribeResize(onChange: () => void): () => void {
  if (typeof window === 'undefined') return () => {};
  window.addEventListener('resize', onChange);
  window.addEventListener('orientationchange', onChange);
  return () => {
    window.removeEventListener('resize', onChange);
    window.removeEventListener('orientationchange', onChange);
  };
}

function readCompactViewport(): boolean {
  const orientation: ViewportOrientation = matchesMediaQuery('(orientation: landscape)')
    ? 'landscape'
    : 'portrait';
  return isCompactViewport(window.innerWidth, window.innerHeight, orientation);
}

function readTouchOrCompact(): boolean {
  return matchesMediaQuery(TOUCH_OR_COMPACT_MEDIA_QUERY);
}

/** `true` when the shell must use overlay drawers instead of docked panels. */
export function useCompactViewport(): boolean {
  return useSyncExternalStore(subscribe, readCompactViewport, () => false);
}

/** `true` on coarse touch devices, compact widths (<= 720px), or short landscape viewports. */
export function useTouchOrCompact(): boolean {
  return useSyncExternalStore(subscribe, readTouchOrCompact, () => false);
}

/** Reactive `window.matchMedia(query).matches` subscription (SSR-safe). */
export function useMediaQuery(query: string, defaultState = false): boolean {
  const sub = useCallback(
    (onChange: () => void) => {
      if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
        return () => {};
      }
      const mql = window.matchMedia(query);
      mql.addEventListener('change', onChange);
      return () => mql.removeEventListener('change', onChange);
    },
    [query],
  );
  return useSyncExternalStore(
    sub,
    () => matchesMediaQuery(query, defaultState),
    () => defaultState,
  );
}

/** Reactive `window.innerWidth` subscription (SSR-safe). */
export function useViewportWidth(defaultWidth = 0): number {
  return useSyncExternalStore(
    subscribeResize,
    () => getViewportWidth(defaultWidth),
    () => defaultWidth,
  );
}

/** `true` when the viewport width is at least `minWidth` px. */
export function useMinWidth(minWidth: number, defaultState = false): boolean {
  return useMediaQuery(`(min-width: ${minWidth}px)`, defaultState);
}
