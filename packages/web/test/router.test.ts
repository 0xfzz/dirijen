import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createClientRuntime } from '@dirijen/web-sdk/client';
import {
  builtinOverlayPageContributions,
  ensureBuiltinOverlayPages,
} from '../src/client/router/builtin-overlay-pages.tsx';
import {
  BUILTIN_PAGE_ROUTES,
  canonicalHref,
  isOverlayPageRoute,
  pageIdOfRoute,
  parseRoute,
  preservedSearch,
  routeHref,
} from '../src/client/router/route.ts';
import { navigate, navigateHref } from '../src/client/router/use-route.ts';

test('parseRoute reads one entity per path segment and nothing from the query', () => {
  assert.deepEqual(parseRoute('/'), { kind: 'home' });
  assert.deepEqual(parseRoute('/session/ses_5'), { kind: 'session', sessionId: 'ses_5' });
  assert.deepEqual(parseRoute('/pane/pane_3'), { kind: 'pane', paneId: 'pane_3' });
  assert.deepEqual(parseRoute('/plugins'), { kind: 'plugins' });
  assert.deepEqual(parseRoute('/gallery'), { kind: 'gallery' });
  assert.deepEqual(parseRoute('/__ui-gallery'), { kind: 'gallery' });

  // Trailing/duplicate slashes normalize instead of creating phantom routes.
  assert.deepEqual(parseRoute('/session/ses_5/'), { kind: 'session', sessionId: 'ses_5' });
  assert.deepEqual(parseRoute('//pane//pane_3'), { kind: 'pane', paneId: 'pane_3' });
});

test('parseRoute round-trips ids that need percent-encoding', () => {
  const sessionId = 'ses/with space+plus';
  const href = routeHref({ kind: 'session', sessionId });
  assert.equal(href, '/session/ses%2Fwith%20space%2Bplus');
  assert.deepEqual(parseRoute(href), { kind: 'session', sessionId });

  const paneId = 'pane_ünïcode';
  assert.deepEqual(parseRoute(routeHref({ kind: 'pane', paneId })), { kind: 'pane', paneId });
});

test('legacy query links still resolve to the same entity', () => {
  assert.deepEqual(parseRoute('/', '?session=ses_9'), { kind: 'session', sessionId: 'ses_9' });
  assert.deepEqual(parseRoute('/', '?pane=pane_1'), { kind: 'pane', paneId: 'pane_1' });
  // Ad-hoc split lists are not state: a saved pane id wins, the list is ignored.
  assert.deepEqual(parseRoute('/', '?session=ses_1&panes=ses_1,ses_2&pane=pane_1'), {
    kind: 'pane',
    paneId: 'pane_1',
  });
  // A split with no pane id (never canonical) collapses to its focused session.
  assert.deepEqual(parseRoute('/', '?session=ses_2&panes=ses_1,ses_2'), {
    kind: 'session',
    sessionId: 'ses_2',
  });
  assert.deepEqual(parseRoute('/', '?panes=ses_1,ses_2'), { kind: 'home' });
});

test('unknown or deeper paths fall back to home instead of 404ing the app', () => {
  assert.deepEqual(parseRoute('/nonsense'), { kind: 'home' });
  assert.deepEqual(parseRoute('/session'), { kind: 'home' });
  assert.deepEqual(parseRoute('/pane/pane_1/extra'), { kind: 'home' });
  assert.deepEqual(parseRoute('/plugins/deep'), { kind: 'home' });
});

test('canonicalHref rewrites legacy locations and is null once canonical', () => {
  assert.equal(canonicalHref('/', '?session=ses_5'), '/session/ses_5');
  assert.equal(canonicalHref('/', '?panes=ses_1,ses_2&pane=pane_2'), '/pane/pane_2');
  assert.equal(canonicalHref('/session/ses_5', '?session=ses_5'), '/session/ses_5');
  assert.equal(canonicalHref('/session/ses_5', ''), null);
  assert.equal(canonicalHref('/pane/pane_1', ''), null);
  assert.equal(canonicalHref('/', ''), null);
  assert.equal(canonicalHref('/session/ses_5/', ''), '/session/ses_5');
  // Host/plugin params survive the rewrite; only route state is consumed.
  assert.equal(canonicalHref('/', '?session=ses_5&safeMode=1'), '/session/ses_5?safeMode=1');
  assert.equal(canonicalHref('/session/ses_5', '?safeMode=1'), null);
  assert.equal(preservedSearch('?session=ses_5&panes=a,b&pane=p&safeMode=1'), '?safeMode=1');
  assert.equal(preservedSearch(''), '');
  assert.equal(canonicalHref('/plugins', ''), null);
  assert.equal(canonicalHref('/', '', '#hash'), null);
  // Unknown single segments are left alone: they may be plugin overlay
  // pages that register asynchronously after boot (rewriting to `/` would
  // destroy the deep link before the page registry can claim it). Deeper
  // unknown paths can never be pages and still collapse home.
  assert.equal(canonicalHref('/browser', ''), null);
  assert.equal(canonicalHref('/nonsense', ''), null);
  assert.equal(canonicalHref('/plugins/deep', ''), '/');
});

/** Minimal browser surface so the store can be driven without a renderer. */
function installFakeBrowser(initial: string): { calls: string[]; restore: () => void } {
  const url = new URL(initial, 'http://example.com');
  const calls: string[] = [];
  const apply = (next: string): void => {
    const parsed = new URL(next, 'http://example.com');
    url.pathname = parsed.pathname;
    url.search = parsed.search;
    url.hash = parsed.hash;
  };
  const listeners = new Map<string, Set<() => void>>();
  const fakeWindow = {
    location: {
      get pathname() {
        return url.pathname;
      },
      get search() {
        return url.search;
      },
      get hash() {
        return url.hash;
      },
      get origin() {
        return url.origin;
      },
    },
    history: {
      pushState: (_state: unknown, _title: string, next: string) => {
        calls.push(`push ${next}`);
        apply(next);
      },
      replaceState: (_state: unknown, _title: string, next: string) => {
        calls.push(`replace ${next}`);
        apply(next);
      },
    },
    addEventListener: (type: string, listener: () => void) => {
      const set = listeners.get(type) ?? new Set();
      set.add(listener);
      listeners.set(type, set);
    },
    removeEventListener: (type: string, listener: () => void) => {
      listeners.get(type)?.delete(listener);
    },
  };
  const previous = (globalThis as { window?: unknown }).window;
  (globalThis as { window?: unknown }).window = fakeWindow;
  return {
    calls,
    restore: () => {
      (globalThis as { window?: unknown }).window = previous;
    },
  };
}

test('navigateHref pushes new routes, replaces on request, and ignores no-ops', () => {
  const { calls, restore } = installFakeBrowser('/session/ses_1');
  try {
    navigateHref('/pane/pane_2');
    navigateHref('/pane/pane_2');
    navigateHref('/session/ses_1', { replace: true });
    assert.deepEqual(calls, ['push /pane/pane_2', 'replace /session/ses_1']);
  } finally {
    restore();
  }
});

test('built-in route specs drive both router parsing and overlay page contributions', () => {
  const gallery = BUILTIN_PAGE_ROUTES.find((route) => route.id === 'gallery');
  const plugins = BUILTIN_PAGE_ROUTES.find((route) => route.id === 'plugins');
  assert.deepEqual(gallery, {
    id: 'gallery',
    path: '/gallery',
    aliases: ['/__ui-gallery'],
    legacyKind: 'gallery',
  });
  assert.deepEqual(plugins, { id: 'plugins', path: '/plugins', legacyKind: 'plugins' });

  for (const route of BUILTIN_PAGE_ROUTES) {
    const expected =
      route.legacyKind === undefined
        ? { kind: 'page' as const, pageId: route.id }
        : { kind: route.legacyKind };
    assert.deepEqual(parseRoute(route.path), expected);
    assert.equal(routeHref(expected), route.path);
    for (const alias of route.aliases ?? []) {
      assert.deepEqual(parseRoute(alias), expected);
      assert.equal(canonicalHref(alias, ''), route.path);
    }
  }

  const contributions = builtinOverlayPageContributions();
  assert.equal(contributions.length, BUILTIN_PAGE_ROUTES.length);
  for (const route of BUILTIN_PAGE_ROUTES) {
    const matches = contributions.filter((contribution) => contribution.id === route.id);
    assert.equal(matches.length, 1, `exactly one overlay contribution for ${route.id}`);
    const contribution = matches[0];
    assert.ok(contribution !== undefined);
    assert.equal(contribution.spec.id, route.id);
    assert.equal(contribution.spec.path, route.path);
    assert.deepEqual(contribution.spec.aliases, route.aliases);
    assert.equal(contribution.spec.legacyKind, route.legacyKind);
    assert.equal(typeof contribution.spec.render, 'function');
  }
});

test('ensureBuiltinOverlayPages registers gallery and plugins once on the overlay point', () => {
  const runtime = createClientRuntime();
  const point = runtime.extensions.points.overlayPage;
  ensureBuiltinOverlayPages(point);
  ensureBuiltinOverlayPages(point);

  assert.equal(point.resolved().length, BUILTIN_PAGE_ROUTES.length);
  for (const route of BUILTIN_PAGE_ROUTES) {
    const found = point.find(route.id);
    assert.ok(found !== undefined);
    assert.equal(found.spec.path, route.path);
    assert.deepEqual(found.spec.aliases, route.aliases);
    assert.equal(found.spec.legacyKind, route.legacyKind);
    assert.equal(typeof found.spec.render, 'function');
  }
  assert.equal(point.resolved().filter((entry) => entry.id === 'gallery').length, 1);
  assert.equal(point.resolved().filter((entry) => entry.id === 'plugins').length, 1);
});

test('overlay navigation maps /gallery and /plugins onto page ids', () => {
  const { calls, restore } = installFakeBrowser('/');
  try {
    navigate({ kind: 'gallery' });
    navigate({ kind: 'plugins' });
    navigate({ kind: 'page', pageId: 'custom' });
    assert.deepEqual(calls, ['push /gallery', 'push /plugins', 'push /custom']);
  } finally {
    restore();
  }

  assert.equal(pageIdOfRoute({ kind: 'gallery' }), 'gallery');
  assert.equal(pageIdOfRoute({ kind: 'plugins' }), 'plugins');
  assert.equal(pageIdOfRoute({ kind: 'page', pageId: 'custom' }), 'custom');
  assert.equal(isOverlayPageRoute({ kind: 'plugins' }), true);
  assert.equal(isOverlayPageRoute({ kind: 'page', pageId: 'custom' }), true);
  assert.equal(isOverlayPageRoute({ kind: 'home' }), false);
  assert.equal(isOverlayPageRoute({ kind: 'session', sessionId: 'ses_1' }), false);
});
