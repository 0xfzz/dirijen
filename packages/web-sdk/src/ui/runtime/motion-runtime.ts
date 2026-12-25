/**
 * Headless per-runtime motion state: bounded live-arrival seen keys and the
 * reactive animation preference watcher (`html[data-animations]` +
 * `prefers-reduced-motion`). No module-level mutable state and no DOM access at
 * runtime creation, so SSR renders stay isolated and side-effect free.
 */

import { MOTION_MAX_SEEN_KEYS } from '../../client/runtime/client-config.ts';

const ANIMATIONS_ATTRIBUTE = 'data-animations';
const REDUCED_MOTION_QUERY = '(prefers-reduced-motion: reduce)';

function prefersReducedMotion(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia(REDUCED_MOTION_QUERY).matches
  );
}

function animationsDisabledByAttribute(): boolean {
  return (
    typeof document !== 'undefined' &&
    typeof document.documentElement?.getAttribute === 'function' &&
    document.documentElement.getAttribute(ANIMATIONS_ATTRIBUTE) === 'off'
  );
}

/** True only when the persisted user setting and OS reduced-motion both allow motion. */
function motionEnabled(): boolean {
  return !animationsDisabledByAttribute() && !prefersReducedMotion();
}

export interface MotionRuntime {
  hasSeen(key: string): boolean;
  markSeen(key: string): void;
  /** Claim an appear key, returning true only for the first owner in this runtime. */
  claim(key: string): boolean;
  clearSeen(): void;
  seenCount(): number;
  subscribe(listener: () => void): () => void;
  getSnapshot(): boolean;
  getServerSnapshot(): boolean;
  dispose(): void;
}

export function createMotionRuntime(): MotionRuntime {
  const seenKeys = new Set<string>();
  const listeners = new Set<() => void>();
  let observer: MutationObserver | null = null;
  let media: MediaQueryList | null = null;

  const notify = (): void => {
    for (const listener of [...listeners]) listener();
  };

  const watch = (): void => {
    if (typeof window === 'undefined') return;
    if (observer === null && typeof MutationObserver !== 'undefined' && typeof document !== 'undefined') {
      observer = new MutationObserver(notify);
      observer.observe(document.documentElement, {
        attributes: true,
        attributeFilter: [ANIMATIONS_ATTRIBUTE],
      });
    }
    if (media === null && typeof window.matchMedia === 'function') {
      media = window.matchMedia(REDUCED_MOTION_QUERY);
      media.addEventListener?.('change', notify);
    }
  };

  const unwatch = (): void => {
    observer?.disconnect();
    observer = null;
    media?.removeEventListener?.('change', notify);
    media = null;
  };

  const runtime: MotionRuntime = {
    hasSeen: (key) => seenKeys.has(key),
    markSeen(key) {
      if (seenKeys.has(key)) return;
      seenKeys.add(key);
      if (seenKeys.size > MOTION_MAX_SEEN_KEYS) {
        const oldest = seenKeys.values().next().value;
        if (oldest !== undefined) seenKeys.delete(oldest);
      }
    },
    claim(key) {
      if (seenKeys.has(key)) return false;
      runtime.markSeen(key);
      return true;
    },
    clearSeen() {
      seenKeys.clear();
    },
    seenCount: () => seenKeys.size,
    subscribe(listener) {
      listeners.add(listener);
      if (listeners.size === 1) watch();
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0) unwatch();
      };
    },
    getSnapshot: motionEnabled,
    // SSR defaults to animations ON, matching the persisted default so the
    // server HTML has no false "disabled" state.
    getServerSnapshot: () => true,
    dispose() {
      unwatch();
      listeners.clear();
      seenKeys.clear();
    },
  };
  return runtime;
}
