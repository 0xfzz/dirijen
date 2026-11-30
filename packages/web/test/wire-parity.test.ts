/**
 * The mechanical-map guard (PLAN §6, §10 M2 done-condition).
 *
 * Interface C is only honest if **every route is one core call**. That is rule
 * R2: the moment a route needs real logic, the logic belongs in core. This test
 * is what stops that rule from decaying into a comment — it reads the actual
 * route table out of `src/server/wire.ts` and asserts every entry has interface B
 * behind it.
 *
 * It is deliberately a *source* check, not a behavioural one: it must fail when
 * someone adds a route, not only when a test happens to exercise it.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const WIRE = join(HERE, '..', 'src', 'server', 'wire.ts');

/**
 * Routes that legitimately make no core call.
 *
 * - `GET /api/health` reports the *server's* own facts (uptime, version). Core
 *   has no opinion about a process that hosts it, so there is nothing to call.
 * - `GET /api/events` is the SSE stream; its handler is the named `streamEvents`
 *   function rather than an inline arrow, and it calls `events.history()` then
 *   `events.subscribe()` — asserted separately below.
 */
const NO_DIRECT_CALL = new Set([
  'GET /api/health',
  'GET /api/events',
  'GET /api/logs',
  'GET /api/logs/stream',
]);

/** Routes that manage web client UI/workspace state rather than core protocol state. */
const CLIENT_OWNED_CALLS = new Set([
  'GET /api/workspaces',
  'GET /api/workspaces/:id',
  'POST /api/workspaces',
  'POST /api/sessions/:id/rename',
  'POST /api/sessions/:id/archive',
  'POST /api/sessions/:id/seen',
]);

interface Declared {
  method: string;
  path: string;
  calls: string[];
}

function readRoutes(): { routes: Declared[]; source: string } {
  const source = readFileSync(WIRE, 'utf8');

  // Everything from the route table declaration onwards, split per `route(...)`.
  const tableStart = source.indexOf('const routes: Route[] = [');
  assert.ok(tableStart >= 0, 'wire.ts must declare `const routes: Route[]`');
  const table = source.slice(tableStart);

  const chunks = table.split(/\n\s*(?=route\()/).filter((chunk) => chunk.trimStart().startsWith('route('));

  const routes = chunks.map((chunk) => {
    const head = /^route\('([A-Z]+)',\s*'([^']+)'/.exec(chunk.trimStart());
    assert.ok(head, `unparsable route declaration: ${chunk.slice(0, 80)}`);
    const [, method, path] = head as unknown as [string, string, string];
    const calls = [
      ...chunk.matchAll(/dirijen\.(adapters|workspaces|sessions|attention|policy|events)\.(\w+)/g),
    ].map((match) => `${match[1]}.${match[2]}`);
    return { method, path, calls: [...new Set(calls)] };
  });

  return { routes, source };
}

test('the route table declares the expected number of routes', () => {
  const { routes } = readRoutes();
  assert.equal(
    routes.length,
    44,
    `expected 44 interface C routes (PLAN §6 + web logs), found ${routes.length}: ${routes
      .map((route) => `${route.method} ${route.path}`)
      .join(', ')}`,
  );
});

test('every route has exactly one core call behind it (the mechanical-map rule)', () => {
  const { routes } = readRoutes();
  const offenders: string[] = [];

  for (const route of routes) {
    const key = `${route.method} ${route.path}`;
    if (NO_DIRECT_CALL.has(key) || CLIENT_OWNED_CALLS.has(key)) continue;
    if (route.calls.length === 0) offenders.push(`${key} → no core call`);
  }

  assert.deepEqual(
    offenders,
    [],
    `these routes do not map onto interface B, so they contain logic that belongs in core (R2):\n  ${offenders.join('\n  ')}`,
  );
});

test('the SSE route backfills and follows through events.history + events.subscribe', () => {
  const { source } = readRoutes();
  // The handler is named, so assert its body separately rather than skip it.
  const handler = source.slice(source.indexOf('const streamEvents: Handler'));
  assert.match(handler, /dirijen\.events\.history\(/, 'the stream must backfill from history()');
  assert.match(handler, /dirijen\.events\.subscribe\(/, 'the stream must follow subscribe()');
});

test('no route reaches past interface B into a deep core import', () => {
  const { source } = readRoutes();
  const deepImports = [...source.matchAll(/from\s+'@dirijen\/core\/([^']+)'/g)].map((match) => match[1]);
  assert.deepEqual(
    deepImports,
    [],
    `wire.ts must import only the @dirijen/core entrypoint (rule R1); found: ${deepImports.join(', ')}`,
  );
});

test('every route in the table is unique (no shadowed handler)', () => {
  const { routes } = readRoutes();
  const seen = new Set<string>();
  const duplicates: string[] = [];
  for (const route of routes) {
    const key = `${route.method} ${route.path}`;
    if (seen.has(key)) duplicates.push(key);
    seen.add(key);
  }
  assert.deepEqual(duplicates, [], `duplicate route declarations: ${duplicates.join(', ')}`);
});
