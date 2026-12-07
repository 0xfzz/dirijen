import { useEffect, useRef, useState } from 'react';

function readVisualViewportHeight(): number {
  if (typeof window === 'undefined') return 900;
  return Math.round(window.visualViewport?.height ?? window.innerHeight);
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
  const maxHeight = options.maxHeight ?? 500;
  const minCollapseDelta = options.minCollapseDelta ?? 160;
  const [viewportHeight, setViewportHeight] = useState(readVisualViewportHeight);
  const baselineHeightRef = useRef(readVisualViewportHeight());

  useEffect(() => {
    if (!options.enabled || typeof window === 'undefined') return;
    const syncViewport = (): void => {
      const next = readVisualViewportHeight();
      setViewportHeight(next);
      if (!options.focused && next > baselineHeightRef.current - 40) {
        baselineHeightRef.current = next;
      }
    };
    syncViewport();
    window.addEventListener('resize', syncViewport);
    window.visualViewport?.addEventListener('resize', syncViewport);
    return () => {
      window.removeEventListener('resize', syncViewport);
      window.visualViewport?.removeEventListener('resize', syncViewport);
    };
  }, [options.enabled, options.focused]);

  return (
    options.enabled &&
    viewportHeight < maxHeight &&
    (options.focused || baselineHeightRef.current - viewportHeight > minCollapseDelta)
  );
}
