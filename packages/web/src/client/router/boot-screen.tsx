/**
 * Shared full-screen boot loader and readiness gate for all routes.
 *
 * Keeps hard refreshes (`Ctrl+Shift+R`) on one calm loading surface across
 * auth check, plugin bootstrap, initial session/pane loading, and lazy route
 * chunk downloads so no route flashes Home or a blank frame.
 */

import { Spinner } from '@dirijen/web-sdk/ui';

export type AuthBootPhase = 'checking' | 'login' | 'ready';

export interface BootGateState {
  readonly authPhase: AuthBootPhase;
  readonly hasEvents: boolean;
  readonly pluginsSettled: boolean;
  /** Initial workspace/sessions/panes load state inside Shell (optional outside Shell). */
  readonly sessionsLoading?: boolean | undefined;
  /** Once Shell completes its very first load, reconnects/refreshes must never re-gate. */
  readonly initialBootDone?: boolean | undefined;
}

/**
 * Single decision rule for holding the full-screen boot loader across auth,
 * plugin registration, and Shell's initial sessions/panes bootstrap.
 */
export function shouldHoldBootScreen(state: BootGateState): boolean {
  if (state.authPhase === 'login') return false;
  if (state.authPhase === 'checking' || !state.hasEvents) return true;
  if (!state.pluginsSettled) return true;
  if (state.sessionsLoading === true && state.initialBootDone !== true) return true;
  return false;
}

export interface BootLoadingScreenProps {
  readonly label?: string | undefined;
}

/** Unified calm loading screen shown until the target route can paint cleanly. */
export function BootLoadingScreen({ label = 'Loading…' }: BootLoadingScreenProps) {
  return (
    <div
      data-slot="auth-booting"
      className="type-body-secondary flex min-h-dvh items-center justify-center gap-2 bg-background pt-[env(safe-area-inset-top)] text-muted-foreground"
    >
      <Spinner size={16} />
      <span>{label}</span>
    </div>
  );
}
