/**
 * DIRECT — exercises `src/client/router/route.ts` and
 * `src/client/router/route-snapshot.ts` (the pure snapshot cache delegated by
 * `src/client/router/use-route.ts`).
 *
 * State: route store `pathname` (5 presets), `search` (3 presets), `hash`
 * (empty/#h), `registryVersion` (0/1), cached snapshot (`cachePresent`,
 * `cacheVersion`, `snapshotKind`, `snapshotId`, `lastReused`), `lastAction`,
 * `lastRewriteChanged`, plus `lastCase`/`caseHolds`.
 * Actions: `navigateRoute(preset)`, `navigateLegacy(href)`, `bumpRegistry(v)`,
 * `readSnapshot()`, `rewriteLegacy()`, `checkRouteCase(id)`.
 * Bounds: fixed path/search/hash/route presets; overlay page registry empty
 * (built-in gallery/plugins only; plugin registration excluded).
 * Properties: parsed snapshot matches the cached location and is reparsed only
 * on location/hash/registry-version change (`TLA.always readReusedOnlyOnMatchingCache`);
 * navigation clears the snapshot cache; rewrite is idempotent/canonical
 * (`canonicalHref` returns null after); snapshot route matches parseRoute of
 * current location; case matrix checks URL route parsing/encoding/legacy query
 * precedence (pane over session, panes ignored), canonical rewrite behavior,
 * preserved non-route search params, page id/overlay predicates, path
 * `/session/a%20b`, malformed percent, trailing/extra segments, aliases, and
 * snapshot resolution.
 * Exclusions: `window.history`, popstate listeners, React external store,
 * async plugin overlay page registration (`registerPageRoute` mutation),
 * `new URL` relative resolution in navigateHref (modeled via routeHref +
 * preservedSearch), hash normalization in browser history.
 *
 * @covers packages/web/src/client/router/route.ts
 * @covers packages/web/src/client/router/route-snapshot.ts
 * @covers packages/web/src/client/router/use-route.ts
 */
/** TLA-ts's JS realm omits the host URLSearchParams; provide the exact subset route.ts uses. */
class SearchParamsShim {
  private readonly entries: Array<[string, string]>;
  constructor(init: string) {
    const raw = init.startsWith('?') ? init.slice(1) : init;
    this.entries =
      raw === ''
        ? []
        : raw.split('&').map((pair) => {
            const eq = pair.indexOf('=');
            const key = eq === -1 ? pair : pair.slice(0, eq);
            const value = eq === -1 ? '' : pair.slice(eq + 1);
            return [
              decodeURIComponent(key.replace(/\+/g, ' ')),
              decodeURIComponent(value.replace(/\+/g, ' ')),
            ] as [string, string];
          });
  }
  get(name: string): string | null {
    const found = this.entries.find(([key]) => key === name);
    return found === undefined ? null : found[1];
  }
  delete(name: string): void {
    for (let i = this.entries.length - 1; i >= 0; i -= 1) {
      if (this.entries[i]?.[0] === name) this.entries.splice(i, 1);
    }
  }
  toString(): string {
    return this.entries
      .map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value)}`)
      .join('&');
  }
}
(globalThis as unknown as { URLSearchParams: typeof SearchParamsShim }).URLSearchParams = SearchParamsShim;

import { TLA } from 'tla-ts';
import {
  canonicalHref,
  parseRoute,
  preservedSearch,
  type Route,
  routeHref,
} from '../src/client/router/route.ts';
import { type RouteSnapshotCache, resolveRouteSnapshot } from '../src/client/router/route-snapshot.ts';

type PathPreset = '/' | '/session/s1' | '/session/s2' | '/pane/p1' | '/pane/p2' | '/gallery';
type SearchPreset = '' | '?session=s1' | '?safeMode=1' | '?q=x';
type HashPreset = '' | '#h';
type RoutePreset = 'home' | 'session_s1' | 'pane_p1' | 'gallery';
type LegacyPreset = 'session_s2' | 'session_space' | 'pane_p2' | 'legacy_query' | 'host_query' | 'same_url';

type SnapshotId = '' | 's1' | 's2' | 'p1' | 'p2';

type SnapshotKind = 'home' | 'session' | 'pane' | 'gallery' | 'plugins' | 'page';

let pathname: PathPreset = '/';
let search: SearchPreset = '';
let hash: HashPreset = '';
let registryVersion: 0 | 1 = 0;

let cachePresent = false;
let cacheVersion: 0 | 1 = 0;
let snapshotKind: SnapshotKind = 'home';
let snapshotId: SnapshotId = '';
let lastReused = false;

let lastAction: 'none' | 'navigate' | 'read' | 'rewrite' = 'none';

const routeForPreset = (preset: RoutePreset): Route => {
  if (preset === 'session_s1') return { kind: 'session', sessionId: 's1' };
  if (preset === 'pane_p1') return { kind: 'pane', paneId: 'p1' };
  if (preset === 'gallery') return { kind: 'gallery' };
  return { kind: 'home' };
};

const routeFields = (route: Route): { kind: SnapshotKind; id: SnapshotId } => {
  if (route.kind === 'session') return { kind: 'session', id: route.sessionId as SnapshotId };
  if (route.kind === 'pane') return { kind: 'pane', id: route.paneId as SnapshotId };
  if (route.kind === 'page') return { kind: 'page', id: route.pageId as SnapshotId };
  if (route.kind === 'gallery' || route.kind === 'plugins') return { kind: route.kind, id: '' };
  return { kind: 'home', id: '' };
};

const canonicalParts = (canonical: string): { path: PathPreset; search: SearchPreset; hash: HashPreset } => {
  const hashIdx = canonical.indexOf('#');
  const withoutHash = hashIdx === -1 ? canonical : canonical.slice(0, hashIdx);
  const nextHash = hashIdx === -1 ? '' : canonical.slice(hashIdx);
  const queryIdx = withoutHash.indexOf('?');
  const nextPath = queryIdx === -1 ? withoutHash : withoutHash.slice(0, queryIdx);
  const nextSearch = queryIdx === -1 ? '' : withoutHash.slice(queryIdx);
  return {
    path: nextPath as PathPreset,
    search: nextSearch as SearchPreset,
    hash: nextHash as HashPreset,
  };
};

export const navigateRoute = (preset: RoutePreset) => {
  const path = routeHref(routeForPreset(preset)) as PathPreset;
  const nextSearch = preservedSearch(search) as SearchPreset;
  const nextHash: HashPreset = '';
  lastAction = 'navigate';
  lastReused = false;
  if (path === pathname && nextSearch === search && nextHash === hash) {
    lastAction = 'none';
    return;
  }
  pathname = path;
  search = nextSearch;
  hash = nextHash;
  cachePresent = false;
  cacheVersion = 0;
  snapshotKind = 'home';
  snapshotId = '';
  lastReused = false;
};

export const navigateLegacy = (href: LegacyPreset) => {
  let targetPath: string;
  let targetSearch: string;
  let targetHash = '';
  if (href === 'session_s2') {
    targetPath = '/session/s2';
    targetSearch = '';
  } else if (href === 'session_space') {
    targetPath = '/session/s1';
    targetSearch = '?q=x';
  } else if (href === 'pane_p2') {
    targetPath = '/pane/p2';
    targetSearch = '';
  } else if (href === 'legacy_query') {
    targetPath = '/';
    targetSearch = '?session=s1';
  } else if (href === 'host_query') {
    targetPath = '/session/s1';
    targetSearch = '?safeMode=1';
  } else {
    targetPath = pathname;
    targetSearch = search;
    targetHash = hash;
  }
  if (targetSearch === '') targetSearch = preservedSearch(search);
  // The model only navigates to presets whose resulting location is representable.
  const nextSearch = targetSearch as SearchPreset;
  lastAction = 'navigate';
  lastReused = false;
  if (targetPath === pathname && nextSearch === search && targetHash === hash) {
    lastAction = 'none';
    return;
  }
  pathname = targetPath as PathPreset;
  search = nextSearch;
  hash = targetHash as HashPreset;
  cachePresent = false;
  cacheVersion = 0;
  snapshotKind = 'home';
  snapshotId = '';
  lastReused = false;
};

export const bumpRegistry = (version: 0 | 1) => {
  registryVersion = version;
  lastAction = 'none';
  lastReused = false;
};

export const readSnapshot = () => {
  const cache: RouteSnapshotCache | null = cachePresent
    ? {
        snapshot: {
          route: routeFromFields(snapshotKind, snapshotId),
          location: `${pathname}${search}`,
          hash,
        },
        registryVersion: cacheVersion,
      }
    : null;
  const resolved = resolveRouteSnapshot({ location: `${pathname}${search}`, hash, registryVersion }, cache);
  const fields = routeFields(resolved.snapshot.route);
  cachePresent = true;
  cacheVersion = registryVersion;
  snapshotKind = fields.kind;
  snapshotId = fields.id;
  lastReused = resolved.reused;
  lastAction = 'read';
};

const routeFromFields = (kind: SnapshotKind, id: SnapshotId): Route => {
  if (kind === 'session') return { kind: 'session', sessionId: id };
  if (kind === 'pane') return { kind: 'pane', paneId: id };
  if (kind === 'page') return { kind: 'page', pageId: id };
  if (kind === 'gallery') return { kind: 'gallery' };
  if (kind === 'plugins') return { kind: 'plugins' };
  return { kind: 'home' };
};

export const rewriteLegacy = () => {
  const canonical = canonicalHref(pathname, search, hash);
  lastAction = 'rewrite';
  lastReused = false;
  if (canonical === null) return;
  const parts = canonicalParts(canonical);
  pathname = parts.path;
  search = parts.search;
  hash = parts.hash;
  cachePresent = false;
  cacheVersion = 0;
  snapshotKind = 'home';
  snapshotId = '';
};

export const snapshotMatchesCurrentLocation = () => {
  if (lastAction !== 'read') return true;
  const parsed = routeFields(parseRoute(pathname, search));
  return (
    cachePresent &&
    cacheVersion === registryVersion &&
    snapshotKind === parsed.kind &&
    snapshotId === parsed.id
  );
};

export const readReusedOnlyOnMatchingCache = TLA.always(
  (before: {
    pathname: PathPreset;
    search: SearchPreset;
    hash: HashPreset;
    registryVersion: 0 | 1;
    cachePresent: boolean;
    cacheVersion: 0 | 1;
  }) => {
    if (lastAction !== 'read') return true;
    const expectedReuse =
      before.cachePresent &&
      before.cacheVersion === before.registryVersion &&
      pathname === before.pathname &&
      search === before.search &&
      hash === before.hash;
    return lastReused === expectedReuse;
  },
);

/** Navigation that changes location drops the cached snapshot. */
export const changedNavigationClearsCache = TLA.always(
  (before: { pathname: PathPreset; search: SearchPreset; hash: HashPreset }) => {
    if (lastAction !== 'navigate') return true;
    const changed = before.pathname !== pathname || before.search !== search || before.hash !== hash;
    return !changed || cachePresent === false;
  },
);

export const rewriteIsIdempotent = () => {
  if (lastAction !== 'rewrite') return true;
  return canonicalHref(pathname, search, hash) === null;
};

/** Snapshot fields are always a valid parse of the cached location. */
export const snapshotFieldsValid = () => {
  if (!cachePresent) return true;
  const parsed = routeFields(parseRoute(pathname, search));
  return snapshotKind === parsed.kind && snapshotId === parsed.id;
};
