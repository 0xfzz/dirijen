import assert from 'node:assert/strict';
import { test } from 'node:test';
import { shouldHoldBootScreen } from '../src/client/router/boot-screen.tsx';
import { isUnresolvedPluginRoute, parseRoute } from '../src/client/router/route.ts';

test('isUnresolvedPluginRoute matches unknown single-segment paths only', () => {
  assert.equal(isUnresolvedPluginRoute('/android', parseRoute('/android')), true);
  assert.equal(isUnresolvedPluginRoute('/browser/', parseRoute('/browser/')), true);
  assert.equal(isUnresolvedPluginRoute('/unknown-page', parseRoute('/unknown-page')), true);

  // Known routes, root, and deeper unknown paths are never unresolved plugin pages.
  assert.equal(isUnresolvedPluginRoute('/', parseRoute('/')), false);
  assert.equal(isUnresolvedPluginRoute('/plugins', parseRoute('/plugins')), false);
  assert.equal(isUnresolvedPluginRoute('/gallery', parseRoute('/gallery')), false);
  assert.equal(isUnresolvedPluginRoute('/__ui-gallery', parseRoute('/__ui-gallery')), false);
  assert.equal(isUnresolvedPluginRoute('/session/ses_1', parseRoute('/session/ses_1')), false);
  assert.equal(isUnresolvedPluginRoute('/pane/pane_1', parseRoute('/pane/pane_1')), false);
  assert.equal(isUnresolvedPluginRoute('/plugins/deep', parseRoute('/plugins/deep')), false);
  assert.equal(isUnresolvedPluginRoute('/a/b/c', parseRoute('/a/b/c')), false);

  // Legacy query-param links that resolve to a session/pane are not unresolved plugin routes.
  assert.equal(isUnresolvedPluginRoute('/android', parseRoute('/android', '?session=ses_1')), false);

  // Once a plugin claims a segment as a page route, it is resolved.
  assert.equal(isUnresolvedPluginRoute('/android', { kind: 'page', pageId: 'android' }), false);
});

test('shouldHoldBootScreen gates every route during initial boot until ready', () => {
  // Login screen never waits on events/plugins.
  assert.equal(
    shouldHoldBootScreen({
      authPhase: 'login',
      hasEvents: false,
      pluginsSettled: false,
    }),
    false,
  );

  // Auth still checking or EventHub not created yet.
  assert.equal(
    shouldHoldBootScreen({
      authPhase: 'checking',
      hasEvents: false,
      pluginsSettled: false,
    }),
    true,
  );
  assert.equal(
    shouldHoldBootScreen({
      authPhase: 'ready',
      hasEvents: false,
      pluginsSettled: true,
    }),
    true,
  );

  // Ready auth + events, waiting for plugins (covers /, /session, /pane, /gallery, /plugins, /<plugin>).
  assert.equal(
    shouldHoldBootScreen({
      authPhase: 'ready',
      hasEvents: true,
      pluginsSettled: false,
    }),
    true,
  );

  // All settled -> reveal route.
  assert.equal(
    shouldHoldBootScreen({
      authPhase: 'ready',
      hasEvents: true,
      pluginsSettled: true,
    }),
    false,
  );
});

test('shouldHoldBootScreen supports initial shell boot latch without re-gating reconnects', () => {
  // Initial load inside Shell (before initialBootDone latches true).
  assert.equal(
    shouldHoldBootScreen({
      authPhase: 'ready',
      hasEvents: true,
      pluginsSettled: true,
      sessionsLoading: true,
      initialBootDone: false,
    }),
    true,
  );

  // Once initialBootDone latches true, later SSE reconnects/refreshes must NOT hold the boot screen.
  assert.equal(
    shouldHoldBootScreen({
      authPhase: 'ready',
      hasEvents: true,
      pluginsSettled: true,
      sessionsLoading: true,
      initialBootDone: true,
    }),
    false,
  );

  // Initial load finished normally.
  assert.equal(
    shouldHoldBootScreen({
      authPhase: 'ready',
      hasEvents: true,
      pluginsSettled: true,
      sessionsLoading: false,
      initialBootDone: false,
    }),
    false,
  );
});
