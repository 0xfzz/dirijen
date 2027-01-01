import { useEffect, useRef, useState } from 'react';
import {
  DEFAULT_KEYBOARD_MAX_HEIGHT,
  DEFAULT_KEYBOARD_MIN_COLLAPSE_DELTA,
  DEFAULT_VISUAL_VIEWPORT_HEIGHT,
  nextKeyboardBaseline,
  readVisualViewportHeightFromEnv,
  shouldCollapseKeyboardViewport,
} from './hook-policy.ts';

function readVisualViewportHeight(): number {
  if (typeof window === 'undefined') return DEFAULT_VISUAL_VIEWPORT_HEIGHT;
  return readVisualViewportHeightFromEnv({
    visualViewportHeight: window.visualViewport?.height,
    innerHeight: window.innerHeight,
  });
}

/**
 * Tracks mobile virtual-keyboard height collapse behind a portable hook so
 * split panes can collapse gracefully to the active pane without inline DOM
 * listeners inside view components.
 */
export function useKeyboardCollapseViewport(options: {
  readonly enabled: boolean;
  readonly focused: boolean;
  readonly maxHeight?: number;
  readonly minCollapseDelta?: number;
}): boolean {
  const maxHeight = options.maxHeight ?? DEFAULT_KEYBOARD_MAX_HEIGHT;
  const minCollapseDelta = options.minCollapseDelta ?? DEFAULT_KEYBOARD_MIN_COLLAPSE_DELTA;
  const [viewportHeight, setViewportHeight] = useState(readVisualViewportHeight);
  const baselineHeightRef = useRef(readVisualViewportHeight());
  const baselineWidthRef = useRef(typeof window === 'undefined' ? 0 : window.innerWidth);

  useEffect(() => {
    if (!options.enabled || typeof window === 'undefined') return;
    const syncViewport = (): void => {
      const next = readVisualViewportHeight();
      setViewportHeight(next);
      // A keyboard never changes the width, so a new width is a rotation: start over from it.
      const rotated = window.innerWidth !== baselineWidthRef.current;
      baselineWidthRef.current = window.innerWidth;
      baselineHeightRef.current = rotated
        ? next
        : nextKeyboardBaseline(baselineHeightRef.current, next, options.focused);
    };
    syncViewport();
    window.addEventListener('resize', syncViewport);
    window.visualViewport?.addEventListener('resize', syncViewport);
    return () => {
      window.removeEventListener('resize', syncViewport);
      window.visualViewport?.removeEventListener('resize', syncViewport);
    };
  }, [options.enabled, options.focused]);

  return shouldCollapseKeyboardViewport({
    enabled: options.enabled,
    focused: options.focused,
    viewportHeight,
    baselineHeight: baselineHeightRef.current,
    maxHeight,
    minCollapseDelta,
  });
}
