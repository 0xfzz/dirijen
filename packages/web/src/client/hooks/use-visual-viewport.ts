import { useEffect } from 'react';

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
      const top = Math.max(0, Math.round(vv?.offsetTop ?? 0));
      const height = Math.max(240, Math.round(vv?.height ?? window.innerHeight));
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
