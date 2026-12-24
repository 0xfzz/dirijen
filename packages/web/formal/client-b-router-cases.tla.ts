/**
 * DIRECT — exercises route parsing/href formatting/canonical rewrite matrix in
 * `src/client/router/route.ts` and snapshot cache resolution in
 * `src/client/router/route-snapshot.ts` (delegates used by
 * `src/client/router/use-route.ts`).
 *
 * State: `lastCase` selects one of 42 URL parsing/formatting/canonical/snapshot
 * scenarios; `caseHolds` records the evaluated result in the action.
 * Bounds: fixed literal paths, legacy query strings, hashes, and snapshot
 * cache locations/versions.
 * Properties: path segments map to home/session/pane/gallery/plugins routes
 * (`/session/`/`/pane/` empty, deeper paths home), percent-encoding round-trips
 * and malformed percent decodes/recannonicalizes, legacy query parsing gives
 * pane precedence over session and ignores pane lists, preserved host params
 * drop selection params, canonicalHref is null when already canonical/unknown
 * single-segment and rewrites legacy/alias/deeper/query locations, and
 * resolveRouteSnapshot reuses only on exact location/hash/registry-version
 * match.
 * Exclusions: `window.history`, popstate/notify, React store, plugin page
 * registration mutation (unknown single segment stays null), `new URL` relative
 * normalization (navigation state models routeHref/preservedSearch directly).
 *
 * @covers packages/web/src/client/router/route.ts
 * @covers packages/web/src/client/router/route-snapshot.ts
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

import {
  canonicalHref,
  isOverlayPageRoute,
  pageIdOfRoute,
  parseRoute,
  preservedSearch,
  type Route,
  routeHref,
} from '../src/client/router/route.ts';
import {
  nextRouteSnapshot,
  type RouteSnapshotCache,
  resolveRouteSnapshot,
} from '../src/client/router/route-snapshot.ts';

type RouteCase =
  | 'parse_home'
  | 'parse_session'
  | 'parse_session_encoded'
  | 'parse_session_trailing'
  | 'parse_session_deeper'
  | 'parse_pane'
  | 'parse_pane_empty'
  | 'parse_gallery_alias'
  | 'parse_plugins'
  | 'parse_unknown_single'
  | 'parse_unknown_deep'
  | 'parse_malformed_percent'
  | 'parse_legacy_query_pane_wins'
  | 'parse_legacy_query_session_trim'
  | 'parse_legacy_query_empty'
  | 'href_home'
  | 'href_session_encode'
  | 'href_pane_encode'
  | 'href_gallery_plugins'
  | 'href_page_fallback'
  | 'href_page_registered'
  | 'href_roundtrip'
  | 'route_page_ids'
  | 'preserved_search_cases'
  | 'canonical_already'
  | 'canonical_legacy_session'
  | 'canonical_preserves_host_param'
  | 'canonical_pane_wins'
  | 'canonical_panes_ignored'
  | 'canonical_unknown_single'
  | 'canonical_unknown_deep'
  | 'canonical_unknown_with_query'
  | 'canonical_gallery_alias'
  | 'canonical_malformed_percent'
  | 'canonical_hash_preserved'
  | 'snapshot_parse_location'
  | 'snapshot_resolve_reuse_matrix'
  | 'snapshot_resolve_invalidate';

type SnapshotId = '' | 's1' | 's2' | 'p1' | 'p2';

const routeFields = (
  route: Route,
): { kind: 'home' | 'session' | 'pane' | 'gallery' | 'plugins' | 'page'; id: SnapshotId } => {
  if (route.kind === 'session') return { kind: 'session', id: route.sessionId as SnapshotId };
  if (route.kind === 'pane') return { kind: 'pane', id: route.paneId as SnapshotId };
  if (route.kind === 'page') return { kind: 'page', id: route.pageId as SnapshotId };
  if (route.kind === 'gallery' || route.kind === 'plugins') return { kind: route.kind, id: '' };
  return { kind: 'home', id: '' };
};

let lastCase: RouteCase | 'none' = 'none';
let caseHolds = true;
const evaluate = (id: RouteCase): boolean => {
  if (id === 'parse_home') return parseRoute('/').kind === 'home';
  if (id === 'parse_session') {
    const route = parseRoute('/session/s1');
    return route.kind === 'session' && route.sessionId === 's1';
  }
  if (id === 'parse_session_encoded') {
    const route = parseRoute('/session/a%20b');
    return route.kind === 'session' && route.sessionId === 'a b';
  }
  if (id === 'parse_session_trailing') return parseRoute('/session/').kind === 'home';
  if (id === 'parse_session_deeper') return parseRoute('/session/s1/extra').kind === 'home';
  if (id === 'parse_pane') {
    const route = parseRoute('/pane/p1');
    return route.kind === 'pane' && route.paneId === 'p1';
  }
  if (id === 'parse_pane_empty') return parseRoute('/pane/').kind === 'home';
  if (id === 'parse_gallery_alias') return parseRoute('/__ui-gallery').kind === 'gallery';
  if (id === 'parse_plugins') return parseRoute('/plugins').kind === 'plugins';
  if (id === 'parse_unknown_single') return parseRoute('/browser').kind === 'home';
  if (id === 'parse_unknown_deep') return parseRoute('/browser/deep').kind === 'home';
  if (id === 'parse_malformed_percent') {
    const route = parseRoute('/session/%ZZ');
    return route.kind === 'session' && route.sessionId === '%ZZ';
  }
  if (id === 'parse_legacy_query_pane_wins') {
    const route = parseRoute('/', '?session=s1&pane=p2');
    return route.kind === 'pane' && route.paneId === 'p2';
  }
  if (id === 'parse_legacy_query_session_trim') {
    const route = parseRoute('/', '?session=%20s1%20');
    return route.kind === 'session' && route.sessionId === 's1';
  }
  if (id === 'parse_legacy_query_empty') {
    return parseRoute('/', '?session=%20').kind === 'home' && parseRoute('/', '?panes=a,b').kind === 'home';
  }
  if (id === 'href_home') return routeHref({ kind: 'home' }) === '/';
  if (id === 'href_session_encode') {
    return routeHref({ kind: 'session', sessionId: 'a b' }) === '/session/a%20b';
  }
  if (id === 'href_pane_encode') {
    return routeHref({ kind: 'pane', paneId: 'p/1' }) === '/pane/p%2F1';
  }
  if (id === 'href_gallery_plugins') {
    return routeHref({ kind: 'gallery' }) === '/gallery' && routeHref({ kind: 'plugins' }) === '/plugins';
  }
  if (id === 'href_page_fallback') {
    return routeHref({ kind: 'page', pageId: 'custom' }) === '/custom';
  }
  if (id === 'href_page_registered') {
    return routeHref({ kind: 'page', pageId: 'gallery' }) === '/gallery';
  }
  if (id === 'href_roundtrip') {
    const routes: readonly Route[] = [
      { kind: 'home' },
      { kind: 'session', sessionId: 's1' },
      { kind: 'session', sessionId: 'a/b' },
      { kind: 'pane', paneId: 'p1' },
      { kind: 'gallery' },
      { kind: 'plugins' },
    ];
    for (const route of routes) {
      const href = routeHref(route);
      const parsed = parseRoute(href.split('?')[0] ?? '/', '');
      if (JSON.stringify(routeFields(parsed)) !== JSON.stringify(routeFields(route))) return false;
    }
    return true;
  }
  if (id === 'route_page_ids') {
    return (
      pageIdOfRoute({ kind: 'home' }) === null &&
      pageIdOfRoute({ kind: 'session', sessionId: 's1' }) === null &&
      pageIdOfRoute({ kind: 'gallery' }) === 'gallery' &&
      pageIdOfRoute({ kind: 'plugins' }) === 'plugins' &&
      pageIdOfRoute({ kind: 'page', pageId: 'custom' }) === 'custom' &&
      isOverlayPageRoute({ kind: 'gallery' }) &&
      isOverlayPageRoute({ kind: 'page', pageId: 'custom' }) &&
      !isOverlayPageRoute({ kind: 'home' }) &&
      !isOverlayPageRoute({ kind: 'session', sessionId: 's1' })
    );
  }
  if (id === 'preserved_search_cases') {
    return (
      preservedSearch('') === '' &&
      preservedSearch('?') === '' &&
      preservedSearch('?session=s1') === '' &&
      preservedSearch('?panes=a,b&pane=p1') === '' &&
      preservedSearch('?session=s1&safeMode=1') === '?safeMode=1' &&
      preservedSearch('?foo=1&bar=2') === '?foo=1&bar=2'
    );
  }
  if (id === 'canonical_already') {
    return (
      canonicalHref('/session/s1', '', '') === null &&
      canonicalHref('/gallery', '', '') === null &&
      canonicalHref('/plugins', '', '') === null &&
      canonicalHref('/', '', '') === null
    );
  }
  if (id === 'canonical_legacy_session') {
    return canonicalHref('/', '?session=s1', '') === '/session/s1';
  }
  if (id === 'canonical_preserves_host_param') {
    return canonicalHref('/', '?session=s1&safeMode=1', '#h') === '/session/s1?safeMode=1#h';
  }
  if (id === 'canonical_pane_wins') {
    return canonicalHref('/', '?session=s1&pane=p2', '') === '/pane/p2';
  }
  if (id === 'canonical_panes_ignored') {
    return canonicalHref('/', '?panes=a,b', '') === '/';
  }
  if (id === 'canonical_unknown_single') {
    return canonicalHref('/browser', '', '') === null;
  }
  if (id === 'canonical_unknown_deep') {
    return canonicalHref('/browser/deep', '', '') === '/';
  }
  if (id === 'canonical_unknown_with_query') {
    return canonicalHref('/browser', '?session=s1', '') === '/session/s1';
  }
  if (id === 'canonical_gallery_alias') {
    return canonicalHref('/__ui-gallery', '', '') === '/gallery';
  }
  if (id === 'canonical_malformed_percent') {
    return canonicalHref('/session/%ZZ', '', '') === '/session/%25ZZ';
  }
  if (id === 'canonical_hash_preserved') {
    return canonicalHref('/session/s1', '?session=s1', '#h') === '/session/s1#h';
  }
  if (id === 'snapshot_parse_location') {
    const snapshot = nextRouteSnapshot('/session/s1?session=s1', '#h');
    return (
      snapshot.route.kind === 'session' &&
      (snapshot.route.kind === 'session' ? snapshot.route.sessionId === 's1' : false) &&
      snapshot.location === '/session/s1?session=s1' &&
      snapshot.hash === '#h'
    );
  }
  if (id === 'snapshot_resolve_reuse_matrix') {
    const cached: RouteSnapshotCache = {
      snapshot: { route: { kind: 'session', sessionId: 's1' }, location: '/session/s1', hash: '' },
      registryVersion: 0,
    };
    const reused = resolveRouteSnapshot({ location: '/session/s1', hash: '', registryVersion: 0 }, cached);
    const versionChanged = resolveRouteSnapshot(
      { location: '/session/s1', hash: '', registryVersion: 1 },
      cached,
    );
    const locationChanged = resolveRouteSnapshot(
      { location: '/gallery', hash: '', registryVersion: 0 },
      cached,
    );
    const hashChanged = resolveRouteSnapshot(
      { location: '/session/s1', hash: '#h', registryVersion: 0 },
      cached,
    );
    const noCache = resolveRouteSnapshot({ location: '/session/s1', hash: '', registryVersion: 0 }, null);
    return (
      reused.reused &&
      reused.snapshot === cached.snapshot &&
      !versionChanged.reused &&
      versionChanged.snapshot.route.kind === 'session' &&
      !locationChanged.reused &&
      locationChanged.snapshot.route.kind === 'gallery' &&
      !hashChanged.reused &&
      hashChanged.snapshot.hash === '#h' &&
      !noCache.reused &&
      noCache.snapshot.location === '/session/s1'
    );
  }
  if (id === 'snapshot_resolve_invalidate') {
    const cached: RouteSnapshotCache = {
      snapshot: { route: { kind: 'page', pageId: 'browser' }, location: '/browser', hash: '' },
      registryVersion: 0,
    };
    const reparsed = resolveRouteSnapshot({ location: '/browser', hash: '', registryVersion: 1 }, cached);
    return reparsed.reused === false && reparsed.registryVersion === 1;
  }
  return false;
};

export const checkRouteCase = (id: RouteCase) => {
  lastCase = id;
  caseHolds = evaluate(id);
};

export const routeCasesHold = () => lastCase === 'none' || caseHolds;
