import { useSyncExternalStore } from 'react';
import { isCompactViewport, type ViewportOrientation } from '../lib/responsive.ts';

// Browser edge for the shared compact-viewport decision. The policy itself is
// pure and lives in `lib/responsive.ts`; this hook only observes the DOM, so the
// shell and the CSS variants can never disagree about the breakpoint.

function subscribe(onChange: () => void): () => void {
  window.addEventListener('resize', onChange);
  window.addEventListener('orientationchange', onChange);
  return () => {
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

/** `true` when the shell must use overlay drawers instead of docked panels. */
export function useCompactViewport(): boolean {
  return useSyncExternalStore(subscribe, readCompactViewport, () => false);
}
