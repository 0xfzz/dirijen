import { useEffect } from 'react';
import { visualViewportCssVars } from './hook-policy.ts';

/**
 * Sync CSS `--app-viewport-top` and `--app-viewport-height` from
 * `window.visualViewport` so the shell, bottom sheets, and dialogs stay inside
 * the visible area when mobile virtual keyboards or dynamic browser bars move.
 */
export function useVisualViewportSync(): void {
  useEffect(() => {
    if (typeof window === 'undefined' || typeof document === 'undefined') return;
    const root = document.documentElement;
    const sync = (): void => {
      const vv = window.visualViewport;
      const { top, height } = visualViewportCssVars({
        visualViewportOffsetTop: vv?.offsetTop,
        visualViewportHeight: vv?.height,
        innerHeight: window.innerHeight,
      });
      root.style.setProperty('--app-viewport-top', `${top}px`);
      root.style.setProperty('--app-viewport-height', `${height}px`);
    };
    sync();
    window.addEventListener('resize', sync);
    window.addEventListener('orientationchange', sync);
    window.visualViewport?.addEventListener('resize', sync);
    window.visualViewport?.addEventListener('scroll', sync);
    return () => {
      window.removeEventListener('resize', sync);
      window.removeEventListener('orientationchange', sync);
      window.visualViewport?.removeEventListener('resize', sync);
      window.visualViewport?.removeEventListener('scroll', sync);
    };
  }, []);
}
