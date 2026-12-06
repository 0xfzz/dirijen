import { useSyncExternalStore } from 'react';
import {
  isCompactViewport,
  TOUCH_OR_COMPACT_MEDIA_QUERY,
  type ViewportOrientation,
} from '../runtime/responsive.ts';

// Browser edge for the shared compact-viewport decision. The policy itself is
// pure and lives in `lib/responsive.ts`; this hook only observes the DOM, so the
// shell and the CSS variants can never disagree about the breakpoint.

function subscribe(onChange: () => void): () => void {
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

function readCompactViewport(): boolean {
  const orientation: ViewportOrientation = window.matchMedia('(orientation: landscape)').matches
    ? 'landscape'
    : 'portrait';
  return isCompactViewport(window.innerWidth, window.innerHeight, orientation);
}

function readTouchOrCompact(): boolean {
  return window.matchMedia(TOUCH_OR_COMPACT_MEDIA_QUERY).matches;
}

/** `true` when the shell must use overlay drawers instead of docked panels. */
export function useCompactViewport(): boolean {
  return useSyncExternalStore(subscribe, readCompactViewport, () => false);
}

/** `true` on coarse touch devices, compact widths (<= 720px), or short landscape viewports. */
export function useTouchOrCompact(): boolean {
  return useSyncExternalStore(subscribe, readTouchOrCompact, () => false);
}
