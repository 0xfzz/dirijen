/**
 * Structural parity checks over the modular `src/server/routes/*.ts` router.
 *
 * Interface B is a contract; Interface C (`wire.ts` + `src/server/routes/*.ts`)
 * is meant to stay a thin HTTP/SSE projection over it. These tests statically
 * extract every Hono route registration and assert:
 *   1. Every interface-C route is registered without duplicates.
 *   2. Non-client-owned routes delegate to `dirijen.<ns>.<method>` (or, for the
 *      harness control plane, to the host's `harnesses.<method>` manager).
 *   3. `GET /api/events` uses both `dirijen.events.history(` and `dirijen.events.subscribe(`.
 *   4. No wire/route module reaches past `@dirijen/protocol`/`@dirijen/runtime` into deep subpaths.
 */

import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const SERVER_DIR = join(HERE, '..', 'src', 'server');
const ROUTES_DIR = join(SERVER_DIR, 'routes');
const WIRE = join(SERVER_DIR, 'wire.ts');
const ROUTER = join(SERVER_DIR, 'router.ts');

const CLIENT_OWNED_ROUTES = new Set<string>([
  'GET /api/auth/status',
  'POST /api/auth/login',
  'POST /api/auth/refresh',
  'POST /api/auth/logout',
  'GET /api/fs/dirs',
  'POST /api/fs/dirs',
  'GET /api/fs/files',
  'GET /api/workspaces',
  'GET /api/workspaces/:id',
  'POST /api/workspaces',
  'PATCH /api/workspaces/:id',
  'DELETE /api/workspaces/:id',
  'POST /api/workspaces/:id/worktrees',
  'DELETE /api/workspaces/:id/worktrees',
  'GET /api/panes',
  'GET /api/panes/:id',
  'POST /api/panes',
  'PATCH /api/panes/:id',
  'DELETE /api/panes/:id',
  'POST /api/attachments',
  'GET /api/attachments/:id',
  'DELETE /api/attachments/:id',
  'GET /api/media/:id',
  'GET /api/logs',
  'GET /api/logs/stream',
  'GET /api/sessions/:id/draft',
  'PUT /api/sessions/:id/draft',
  'DELETE /api/sessions/:id/draft',
  'GET /api/prompts/history',
  'GET /api/recall/config',
  'PUT /api/recall/config',
]);

const NO_DIRECT_CALL = new Set<string>(['GET /api/health']);

/**
 * Platform plugin control plane (`routes/plugins.ts`). These routes manage the
 * plugin lifecycle and serve plugin assets — they read/write the `plugins`
 * SQLite tables through the `PluginManager`, not `dirijen.<ns>` — so they are
 * exempt from the mechanical-map rule alongside the client-owned routes.
 */
const PLUGIN_CONTROL_ROUTES = new Set<string>([
  'GET /api/plugins',
  'GET /api/plugins/agent-tools',
  'GET /api/plugins/bootstrap',
  'POST /api/plugins/install',
  'POST /api/plugins/reorder',
  'POST /api/plugins/:id/enable',
  'POST /api/plugins/:id/disable',
  'POST /api/plugins/:id/reload',
  'PATCH /api/plugins/:id/settings',
  'DELETE /api/plugins/:id',
  'GET /api/plugins/:id/kv',
  'PUT /api/plugins/:id/kv',
  'DELETE /api/plugins/:id/kv',
  'GET /api/plugins/:id/assets/:file{.+}',
]);

/**
 * Harness control plane (`routes/adapters.ts`). A harness is discovered, loaded,
 * and hot-registered by the host's `AdapterHarnessManager` — core has no install
 * or discovery surface by design — so these routes delegate to
 * `harnesses.<method>()` rather than `dirijen.<ns>`. The mechanical-map rule still
 * applies, one level up: each of these must call the manager.
 */
const HARNESS_CONTROL_ROUTES = new Set<string>([
  'GET /api/adapters/catalog',
  'POST /api/adapters/install',
  'POST /api/adapters/:id/enable',
  'POST /api/adapters/:id/disable',
  'POST /api/adapters/:id/reload',
  'POST /api/adapters/:id/probe',
  'PATCH /api/adapters/:id/settings',
  'DELETE /api/adapters/:id',
  'GET /api/adapters/:id/assets/:file{.+}',
]);

interface ParsedRoute {
  key: string;
  file: string;
  body: string;
}

function readRouteModules(): {
  files: Array<{ name: string; path: string; source: string }>;
  routes: ParsedRoute[];
} {
  const entries = readdirSync(ROUTES_DIR)
    .filter((name) => name.endsWith('.ts'))
    .sort();

  const files = entries.map((name) => {
    const path = join(ROUTES_DIR, name);
    return { name, path, source: readFileSync(path, 'utf8') };
  });

  const routes: ParsedRoute[] = [];
  const pattern = /\bapp\.(get|post|put|patch|delete)\(\s*'([^']+)'\s*,/g;

  for (const file of files) {
    const matches = [...file.source.matchAll(pattern)];
    for (let i = 0; i < matches.length; i += 1) {
      const match = matches[i];
      if (!match) continue;
      const method = (match[1] ?? '').toUpperCase();
      const routePath = match[2] ?? '';
      const start = match.index ?? 0;
      const end = matches[i + 1]?.index ?? file.source.length;
      routes.push({
        key: `${method} ${routePath}`,
        file: file.name,
        body: file.source.slice(start, end),
      });
    }
  }

  return { files, routes };
}

test('the route table declares the expected number of routes', () => {
  const { routes } = readRouteModules();
  // 85 built-in interface-C routes (incl. session search/recall/view,
  // preview, pointer, recall settings/rebuild, tool-media reads, and the
  // single-request boot snapshot `GET /api/bootstrap`) + 14 platform
  // plugin-control routes (`routes/plugins.ts`, incl. `GET /api/plugins/agent-tools`)
  // + 19 adapter routes (`routes/adapters.ts`, including built-in integration
  // status/install) + 25 coordination routes (`routes/coordination.ts`) = 143.
  assert.equal(
    routes.length,
    143,
    `expected 143 interface C routes across routes/*.ts, found ${routes.length}: ${routes
      .map((r) => r.key)
      .join(', ')}`,
  );
});

test('every route has a core call behind it (the mechanical-map rule)', () => {
  const { routes } = readRouteModules();
  const missing: string[] = [];

  for (const route of routes) {
    if (HARNESS_CONTROL_ROUTES.has(route.key)) {
      // The control plane's implementation is the host manager — `manager`,
      // `harnesses`, or the `requireManager(services)` accessor — not core.
      if (!/\b(harnesses|manager)\.[a-zA-Z]+\(|\brequireManager\(/.test(route.body)) {
        missing.push(`${route.key} (${route.file})`);
      }
      continue;
    }
    if (
      NO_DIRECT_CALL.has(route.key) ||
      CLIENT_OWNED_ROUTES.has(route.key) ||
      PLUGIN_CONTROL_ROUTES.has(route.key)
    )
      continue;
    if (route.file === 'coordination.ts') {
      if (!/\bservice\.(?:[a-z]+\s*\.\s*[a-zA-Z]+|integrateWorkspace)\(/.test(route.body)) {
        missing.push(`${route.key} (${route.file})`);
      }
      continue;
    }
    if (!/\bdirijen\.[a-z]+\s*\.\s*[a-zA-Z]+\(/.test(route.body)) {
      missing.push(`${route.key} (${route.file})`);
    }
  }

  assert.deepEqual(
    missing,
    [],
    `routes without a dirijen.<ns>.<method> (or harnesses.<method>) call: ${missing.join(', ')}`,
  );
});

test('the SSE route backfills and follows through events.history + events.subscribe', () => {
  const { routes } = readRouteModules();
  const sse = routes.find((r) => r.key === 'GET /api/events');
  assert.ok(sse, 'GET /api/events must be registered');
  assert.match(sse.body, /dirijen\.events\s*\.history\(/);
  assert.match(sse.body, /dirijen\.events\s*\.subscribe\(/);
});

test('no wire or route module reaches past interface B into a deep protocol/runtime import', () => {
  const { files } = readRouteModules();
  const targets = [WIRE, ROUTER, ...files.map((f) => f.path)];
  const deepImports: string[] = [];

  for (const filePath of targets) {
    const source = readFileSync(filePath, 'utf8');
    const matches = source.matchAll(/from\s+['"]@dirijen\/(?:protocol|runtime|core)\/[^'"]+['"]/g);
    for (const m of matches) {
      deepImports.push(`${filePath}: ${m[0]}`);
    }
  }

  assert.deepEqual(
    deepImports,
    [],
    `wire layer must import only the @dirijen/protocol and @dirijen/runtime entrypoints (rule R1); found: ${deepImports.join(', ')}`,
  );
});

test('every route in the table is unique (no shadowed handler)', () => {
  const { routes } = readRouteModules();
  const counts = new Map<string, number>();
  for (const route of routes) {
    counts.set(route.key, (counts.get(route.key) ?? 0) + 1);
  }
  const duplicates = [...counts.entries()].filter(([, n]) => n > 1).map(([key]) => key);
  assert.deepEqual(duplicates, [], `duplicate routes found: ${duplicates.join(', ')}`);
});
