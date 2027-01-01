import { overlayPageExtensionPoint } from '@dirijen/web-sdk/client';

/**
 * Path routing for the app shell.
 *
 * The URL names *what is open*, one entity per path segment, and nothing else:
 *
 *   /                      home (no conversation open)
 *   /session/<sessionId>   one conversation
 *   /pane/<paneId>         one saved pane (its members, template, slots, sizes)
 *   /plugins               plugin manager
 *   /gallery               UI gallery
 *   /<pageId>              plugin-contributed overlay page
 *
 * Query strings are not state. A split layout is never described by a list of
 * session ids — it only exists as a saved pane — so `/pane/<id>` is the whole
 * address of a multi-pane view and it can always be reconstructed from the
 * server. Focus, scroll, and drawer visibility are view state and stay out of
 * the URL on purpose.
 *
 * Anything else is not a route: unknown paths fall back to home, and legacy
 * `?session=` / `?pane=` links are still parsed so old bookmarks and plugin
 * links keep working (`canonicalHref` rewrites them to the path form).
 */

export interface PageRouteSpec {
  readonly id: string;
  readonly path: string;
  readonly aliases?: readonly string[] | undefined;
  /** Built-in route discriminator kept for backwards-compatible route equality. */
  readonly legacyKind?: 'gallery' | 'plugins' | undefined;
}

const pageRouteRegistry = new Map<string, PageRouteSpec>();
const pageSegmentLookup = new Map<string, PageRouteSpec>();

function normalizeSegment(pathOrSegment: string): string {
  return pathOrSegment.replace(/^\/+|\/+$/g, '');
}

/** Register an overlay page route (built-in or plugin-contributed). */
export function registerPageRoute(spec: PageRouteSpec): void {
  pageRouteRegistry.set(spec.id, spec);
  pageSegmentLookup.set(normalizeSegment(spec.path), spec);
  for (const alias of spec.aliases ?? []) {
    pageSegmentLookup.set(normalizeSegment(alias), spec);
  }
}

function lookupPageBySegment(segment: string): PageRouteSpec | undefined {
  for (const contribution of overlayPageExtensionPoint.resolved()) {
    const spec = contribution.spec;
    if (normalizeSegment(spec.path) === segment) return spec;
    if (spec.aliases?.some((alias) => normalizeSegment(alias) === segment)) return spec;
  }
  return pageSegmentLookup.get(segment);
}

function lookupPageById(id: string): PageRouteSpec | undefined {
  return overlayPageExtensionPoint.find(id)?.spec ?? pageRouteRegistry.get(id);
}

export const BUILTIN_PAGE_ROUTES: readonly PageRouteSpec[] = [
  { id: 'gallery', path: '/gallery', aliases: ['/__ui-gallery'], legacyKind: 'gallery' },
  { id: 'plugins', path: '/plugins', legacyKind: 'plugins' },
];

for (const spec of BUILTIN_PAGE_ROUTES) {
  registerPageRoute(spec);
}

export type Route =
  | { readonly kind: 'home' }
  | { readonly kind: 'session'; readonly sessionId: string }
  | { readonly kind: 'pane'; readonly paneId: string }
  | { readonly kind: 'gallery' }
  | { readonly kind: 'plugins' }
  | { readonly kind: 'page'; readonly pageId: string };

/** Resolve the overlay page id addressed by `route`, or `null` for main shell routes. */
export function pageIdOfRoute(route: Route): string | null {
  if (route.kind === 'gallery' || route.kind === 'plugins') return route.kind;
  if (route.kind === 'page') return route.pageId;
  return null;
}

export function isOverlayPageRoute(route: Route): boolean {
  return pageIdOfRoute(route) !== null;
}

const SESSION_SEGMENT = 'session';
const PANE_SEGMENT = 'pane';

const HOME: Route = { kind: 'home' };

function decodeSegment(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

function pathSegments(pathname: string): string[] {
  return pathname
    .split('/')
    .filter((segment) => segment !== '')
    .map(decodeSegment);
}

/** Legacy pre-router links carried the selection in the query string. */
function routeFromSearch(search: string): Route {
  if (search === '') return HOME;
  const params = new URLSearchParams(search);
  // `pane` wins: a saved pane fully describes its layout, so the ad-hoc
  // `panes=a,b,c` list older links carried is intentionally ignored.
  const paneId = params.get('pane')?.trim() ?? '';
  if (paneId !== '') return { kind: 'pane', paneId };
  const sessionId = params.get('session')?.trim() ?? '';
  if (sessionId !== '') return { kind: 'session', sessionId };
  return HOME;
}

/** Parses a pathname (plus legacy search) into the current `Route`. */
export function parseRoute(pathname: string, search = ''): Route {
  const segments = pathSegments(pathname);
  if (segments.length === 0) return routeFromSearch(search);

  const [feature, id, ...rest] = segments;
  if (id !== undefined && rest.length === 0) {
    if (feature === SESSION_SEGMENT && id !== '') return { kind: 'session', sessionId: id };
    if (feature === PANE_SEGMENT && id !== '') return { kind: 'pane', paneId: id };
  }
  if (id === undefined && feature !== undefined) {
    const pageSpec = lookupPageBySegment(feature);
    if (pageSpec !== undefined) {
      return pageSpec.legacyKind !== undefined
        ? { kind: pageSpec.legacyKind }
        : { kind: 'page', pageId: pageSpec.id };
    }
  }
  // Unrecognized path (or a deeper one than the router owns): keep legacy links
  // usable, otherwise fall back to home.
  return routeFromSearch(search);
}

/** Formats a `Route` as the canonical path. */
export function routeHref(route: Route): string {
  switch (route.kind) {
    case 'session':
      return `/${SESSION_SEGMENT}/${encodeURIComponent(route.sessionId)}`;
    case 'pane':
      return `/${PANE_SEGMENT}/${encodeURIComponent(route.paneId)}`;
    case 'gallery':
    case 'plugins':
    case 'page': {
      const pageId = pageIdOfRoute(route);
      if (pageId === null) return '/';
      return lookupPageById(pageId)?.path ?? `/${encodeURIComponent(pageId)}`;
    }
    default:
      return '/';
  }
}

/** Query keys the router consumes; every other param belongs to the host or a plugin. */
const SELECTION_PARAMS = ['session', 'panes', 'pane'] as const;

/**
 * Search params that are not route state, kept verbatim across rewrites and
 * in-app navigation. `?safeMode=1` must survive a redirect, and so must any
 * future host or plugin flag.
 */
export function preservedSearch(search: string): string {
  if (search === '' || search === '?') return '';
  const params = new URLSearchParams(search);
  for (const key of SELECTION_PARAMS) params.delete(key);
  const rest = params.toString();
  return rest === '' ? '' : `?${rest}`;
}

/**
 * Returns `true` when `pathname` is a single unrecognized path segment that
 * may still belong to a plugin overlay page registering asynchronously after
 * boot. Legacy query links that already resolve to a session/pane are not
 * unresolved plugin routes.
 */
export function isUnresolvedPluginRoute(pathname: string, route: Route): boolean {
  return route.kind === 'home' && pathSegments(pathname).length === 1;
}

/**
 * Returns the URL a legacy or untidy location should be rewritten to, or `null`
 * when the location is already canonical. Call once on boot and on `popstate`
 * so an old `?session=` link becomes `/session/<id>` without a reload.
 */
export function canonicalHref(pathname: string, search: string, hash = ''): string | null {
  const route = parseRoute(pathname, search);
  // An unknown single segment may be a plugin overlay page that has not
  // registered yet (plugins load asynchronously after boot). Rewriting it
  // to `/` here would destroy the deep link before the page registry ever
  // gets a chance to claim it, so leave such paths untouched: they render
  // as home until (unless) a plugin registers the segment. Deeper unknown
  // paths can never be pages and still collapse home.
  if (isUnresolvedPluginRoute(pathname, route)) return null;
  const next = `${routeHref(route)}${preservedSearch(search)}${hash}`;
  const current = `${pathname}${search}${hash}`;
  return next === current ? null : next;
}
