/**
 * Reactive route store for the app shell.
 *
 * One module-level store, one snapshot object per location, so every consumer
 * (`Shell`, sidebar rows, plugin surfaces) re-renders from the same read.
 * Both `pushState`/`replaceState` and the browser's back/forward (`popstate`)
 * feed the same listener set, which keeps the URL the single input of truth for
 * "what is open" — no parallel React state that can drift from it.
 */

import { overlayPageExtensionPoint } from '@dirijen/web-sdk/client';
import { useSyncExternalStore } from 'react';
import { canonicalHref, preservedSearch, type Route, routeHref } from './route.ts';
import { type RouteSnapshot, type RouteSnapshotCache, resolveRouteSnapshot } from './route-snapshot.ts';

export type { RouteSnapshot } from './route-snapshot.ts';

const listeners = new Set<() => void>();
let snapshotCache: RouteSnapshotCache | null = null;
function currentLocation(): { location: string; hash: string } {
  if (typeof window === 'undefined') return { location: '/', hash: '' };
  return { location: `${window.location.pathname}${window.location.search}`, hash: window.location.hash };
}

function readSnapshot(): RouteSnapshot {
  const { location, hash } = currentLocation();
  const registryVersion = overlayPageExtensionPoint.getSnapshot();
  const resolved = resolveRouteSnapshot({ location, hash, registryVersion }, snapshotCache);
  snapshotCache = { snapshot: resolved.snapshot, registryVersion: resolved.registryVersion };
  return resolved.snapshot;
}

function notify(): void {
  for (const listener of listeners) listener();
}

/** One `popstate` binding for the whole app, attached while someone listens. */
function onPopState(): void {
  // A new location arrived from history: drop the cached snapshot.
  snapshotCache = null;
  notify();
}

function subscribe(listener: () => void): () => void {
  if (typeof window === 'undefined') return () => {};
  if (listeners.size === 0) window.addEventListener('popstate', onPopState);
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) window.removeEventListener('popstate', onPopState);
  };
}

export interface NavigateOptions {
  /** Replace the current entry instead of pushing a new one (default: push). */
  readonly replace?: boolean;
}

/** Navigates to `href`, normalizing legacy locations first. */
export function navigateHref(href: string, options: NavigateOptions = {}): void {
  if (typeof window === 'undefined') return;
  const target = new URL(href, window.location.origin);
  // Host/plugin params (`?safeMode=1`) are not route state but must survive
  // navigation; a route href never carries them itself.
  if (target.search === '') target.search = preservedSearch(window.location.search);
  const next = `${target.pathname}${target.search}${target.hash}`;
  const current = `${window.location.pathname}${window.location.search}${window.location.hash}`;
  if (next === current) return;
  if (options.replace === true) window.history.replaceState(null, '', next);
  else window.history.pushState(null, '', next);
  snapshotCache = null;
  // `replaceState` does not emit popstate, so the store notifies explicitly.
  notify();
}

/** Navigates to a `Route`. */
export function navigate(route: Route, options: NavigateOptions = {}): void {
  navigateHref(routeHref(route), options);
}

/**
 * Rewrites a legacy `?session=`/`?pane=` location to its path form without
 * adding a history entry. Returns `true` when a rewrite happened.
 */
export function canonicalizeLocation(): boolean {
  if (typeof window === 'undefined') return false;
  const { pathname, search, hash } = window.location;
  const canonical = canonicalHref(pathname, search, hash);
  if (canonical === null) return false;
  window.history.replaceState(null, '', canonical);
  snapshotCache = null;
  notify();
  return true;
}

/** The current route plus its location; re-renders on navigation. */
export function useRoute(): RouteSnapshot {
  return useSyncExternalStore(subscribe, readSnapshot, readSnapshot);
}
