/**
 * Pure route-to-pane-layout derivation for `hooks/use-pane-view.ts`.
 *
 * Focus stays view state; the URL only addresses a session or a saved pane.
 * Extracted so the route identity/layout mapping and commit target can be
 * modeled without React effects.
 */
import type { Pane } from '@dirijen/web-sdk';
import type { Route } from '../router/route.ts';
import { openWorkspacePaneState, type PaneLayoutState } from '../thread/panes.ts';

export const EMPTY_LAYOUT: PaneLayoutState = { paneIds: [], activeId: null };

/** Persisted layout fields; a change here means the server pane moved under us. */
export function layoutSignature(layout: PaneLayoutState): string {
  return JSON.stringify([
    layout.workspacePaneId ?? null,
    layout.paneIds,
    layout.template ?? null,
    layout.slots ?? null,
    layout.sizes ?? null,
    layout.maximizedSessionId ?? null,
  ]);
}

export function sessionLayout(sessionId: string): PaneLayoutState {
  return { paneIds: [sessionId], activeId: sessionId };
}

/** Derive the layout the current route addresses, preserving focus when still valid. */
export function targetLayout(
  route: Route,
  panes: readonly Pane[],
  sessionIds: ReadonlySet<string>,
  previous: PaneLayoutState,
): PaneLayoutState {
  switch (route.kind) {
    case 'session':
      return sessionLayout(route.sessionId);
    case 'pane': {
      const pane = panes.find((candidate) => candidate.id === route.paneId);
      if (!pane) return previous;
      const focus =
        previous.activeId !== null && previous.paneIds.includes(previous.activeId)
          ? previous.activeId
          : undefined;
      return openWorkspacePaneState(pane, sessionIds, focus);
    }
    default:
      return EMPTY_LAYOUT;
  }
}

/** Session/pane the URL should address for `next`, or home. */
export function routeIdentityOf(next: PaneLayoutState): Route {
  if (next.workspacePaneId) return { kind: 'pane', paneId: next.workspacePaneId };
  if (next.paneIds.length === 1) {
    const only = next.paneIds[0];
    if (only !== undefined) return { kind: 'session', sessionId: only };
  }
  return { kind: 'home' };
}

/** Whether a route already addresses the layout identity (no navigation needed). */
export function routeMatchesLayout(current: Route, next: PaneLayoutState): boolean {
  const target = routeIdentityOf(next);
  return (
    (target.kind === 'pane' && current.kind === 'pane' && current.paneId === target.paneId) ||
    (target.kind === 'session' && current.kind === 'session' && current.sessionId === target.sessionId) ||
    (target.kind === 'home' && current.kind === 'home')
  );
}

/** A session route already matches when the same session is active with no saved pane id. */
export function sessionRouteAlreadyApplied(current: PaneLayoutState, sessionId: string): boolean {
  return current.workspacePaneId === undefined && current.activeId === sessionId;
}
