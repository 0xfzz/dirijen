/**
 * Narrow browser DOM adapter for shell focus restoration.
 *
 * Keeping the unavoidable `document` lookups here lets the chrome controller
 * run under tests/non-DOM renderers by injecting a fake adapter.
 */
export interface ShellDomAdapter {
  /**
   * Move focus to the main shell reading surface when a newly closed drawer
   * left focus on nothing (body or a detached node). Returns true when focus
   * was moved.
   */
  restoreFocusFallback(): boolean;
}

export const browserShellDomAdapter: ShellDomAdapter = {
  restoreFocusFallback(): boolean {
    if (typeof document === 'undefined') return false;
    const active = document.activeElement;
    if (active !== null && active !== document.body && active.isConnected) return false;
    const target =
      document.querySelector<HTMLElement>('[data-ui="composer-input"]') ??
      document.getElementById('main-content') ??
      document.querySelector<HTMLElement>('[data-ui="main-pane"]');
    if (target === null) return false;
    target.focus({ preventScroll: true });
    return true;
  },
};
