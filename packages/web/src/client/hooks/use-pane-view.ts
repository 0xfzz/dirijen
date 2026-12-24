/**
 * Route-driven pane layout.
 *
 * `/session/<id>` addresses one conversation; `/pane/<id>` addresses one saved
 * pane. There is no ad-hoc split: a multi-pane layout only exists as a server
 * pane, so the route is always enough to reconstruct the view, and a live
 * `pane.*` frame re-derives it in every tab without a reload.
 *
 * Focus inside a pane (`activeId`) is view state: it never navigates and never
 * rewrites the pane unless the user moves a session, a slot, a template, or a
 * split size.
 */

import type { Pane } from '@dirijen/web-sdk';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  EMPTY_LAYOUT,
  layoutSignature,
  routeIdentityOf,
  routeMatchesLayout,
  sessionRouteAlreadyApplied,
  targetLayout,
} from '../lib/pane-view-logic.ts';
import type { Route } from '../router/route.ts';
import { navigate } from '../router/use-route.ts';
import type { PaneLayoutState } from '../thread/panes.ts';

export interface UsePaneViewOptions {
  readonly route: Route;
  readonly panes: readonly Pane[];
  /** Session ids that currently exist; stale members are dropped from the view. */
  readonly sessionIds: ReadonlySet<string>;
  readonly loading: boolean;
  /** Called once when a routed pane no longer exists (deleted elsewhere). */
  readonly onMissingPane?: ((paneId: string) => void) | undefined;
}

export interface PaneView {
  readonly layout: PaneLayoutState;
  /** Applies a layout and keeps the URL in step with what the layout addresses. */
  readonly commit: (next: PaneLayoutState) => void;
}

export function usePaneView({
  route,
  panes,
  sessionIds,
  loading,
  onMissingPane,
}: UsePaneViewOptions): PaneView {
  const [layout, setLayout] = useState<PaneLayoutState>(() =>
    targetLayout(route, panes, sessionIds, EMPTY_LAYOUT),
  );
  const layoutRef = useRef(layout);
  const routeRef = useRef(route);
  const reportedMissingRef = useRef(new Set<string>());
  routeRef.current = route;

  const apply = useCallback((next: PaneLayoutState) => {
    layoutRef.current = next;
    setLayout(next);
  }, []);

  // Keep the local layout aligned with the route and with live pane frames.
  useEffect(() => {
    const current = layoutRef.current;
    if (route.kind === 'pane') {
      const pane = panes.find((candidate) => candidate.id === route.paneId);
      if (pane === undefined) {
        if (!loading && !reportedMissingRef.current.has(route.paneId)) {
          reportedMissingRef.current.add(route.paneId);
          onMissingPane?.(route.paneId);
        }
        return;
      }
    }
    // Sessions are still streaming in: deriving now would null every slot.
    if (loading && sessionIds.size === 0 && current.paneIds.length > 0) return;

    const target = targetLayout(route, panes, sessionIds, current);
    if (route.kind === 'session') {
      const alreadyThere = sessionRouteAlreadyApplied(current, route.sessionId);
      if (!alreadyThere) apply(target);
      return;
    }
    if (layoutSignature(target) !== layoutSignature(current)) apply(target);
  }, [apply, loading, onMissingPane, panes, route, sessionIds]);

  const commit = useCallback(
    (next: PaneLayoutState) => {
      apply(next);
      const current = routeRef.current;
      if (!routeMatchesLayout(current, next)) navigate(routeIdentityOf(next));
    },
    [apply],
  );

  return { layout, commit };
}
