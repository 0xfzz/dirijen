/**
 * Pure drawer-dismissal rules for the shell chrome controller.
 *
 * Kept React/DOM-free so the compact transition and dialog-open rules stay
 * testable and modelable without mounting the shell.
 */
export interface ShellDrawerState {
  readonly sessionsOpen: boolean;
  readonly detailOpen: boolean;
  readonly detailMaximized: boolean;
}

export const CLOSED_SHELL_DRAWERS: ShellDrawerState = Object.freeze({
  sessionsOpen: false,
  detailOpen: false,
  detailMaximized: false,
});

/**
 * Compact shells render drawers as modal sheets, so crossing into compact or
 * opening any dialog on a compact shell must dismiss both drawers first. The
 * wide->compact transition is keyed on `wasCompact` so opening a drawer while
 * already compact is never immediately undone.
 */
export function shouldDismissShellDrawers(
  compact: boolean,
  wasCompact: boolean,
  dialogsOpen: boolean,
): boolean {
  return compact && (!wasCompact || dialogsOpen);
}
