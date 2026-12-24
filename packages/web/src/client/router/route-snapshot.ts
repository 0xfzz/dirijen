/**
 * Pure snapshot parsing/caching for the reactive route store.
 *
 * Kept free of `window`, React, and mutable module state so the cache invariant
 * — a snapshot is reused only for the same location, hash, and overlay registry
 * version — can be exercised directly. `use-route.ts` owns the browser wiring
 * and stores the `RouteSnapshotCache` returned here.
 */
import { parseRoute, type Route } from './route.ts';

export interface RouteSnapshot {
  readonly route: Route;
  /** `pathname + search` of the location this snapshot was parsed from. */
  readonly location: string;
  readonly hash: string;
}

export interface RouteSnapshotCache {
  readonly snapshot: RouteSnapshot;
  readonly registryVersion: number;
}

export interface RouteSnapshotInput {
  readonly location: string;
  readonly hash: string;
  readonly registryVersion: number;
}

export interface RouteSnapshotResolution {
  readonly snapshot: RouteSnapshot;
  readonly registryVersion: number;
  readonly reused: boolean;
}

/** Parse one `pathname + search` location and keep its hash alongside it. */
export function nextRouteSnapshot(location: string, hash: string): RouteSnapshot {
  const pathname = location.split('?')[0] ?? '/';
  const search = location.slice(pathname.length);
  return { route: parseRoute(pathname, search), location, hash };
}

/**
 * Reuse the cached snapshot only when both the location and the overlay-page
 * registry version still match; a newly registered plugin page therefore makes
 * a previously-home deep link reparse as that page.
 */
export function resolveRouteSnapshot(
  input: RouteSnapshotInput,
  cache: RouteSnapshotCache | null,
): RouteSnapshotResolution {
  if (
    cache !== null &&
    cache.snapshot.location === input.location &&
    cache.snapshot.hash === input.hash &&
    cache.registryVersion === input.registryVersion
  ) {
    return { snapshot: cache.snapshot, registryVersion: input.registryVersion, reused: true };
  }
  return {
    snapshot: nextRouteSnapshot(input.location, input.hash),
    registryVersion: input.registryVersion,
    reused: false,
  };
}
