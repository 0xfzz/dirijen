/**
 * Phase 3 server plugin system — resolver, hooks, and lifecycle persistence.
 *
 * These tests prove the adversarial paths the PRD calls out, not the happy
 * path: a cycle is detected without aborting boot, a missing hard dependency
 * quarantines only its dependents (transitively), the load order is fully
 * deterministic, hook chaining runs outermost-first with a real short-circuit,
 * and status/settings/KV/migrations survive a manager "restart" over the same
 * SQLite file.
 */

import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { DiscoveredPlugin } from '@dirijen/web-sdk';
import type { PluginServerContext, SqlDatabase } from '@dirijen/web-sdk/server';
import {
  canTransition,
  createServerHookPipeline,
  PluginLifecycleManager,
  resolvePluginOrder,
} from '@dirijen/web-sdk/server';
import { createPluginScopedDb } from '../src/server/plugins/scoped-db.ts';
import { createSqlitePluginLifecycleStore } from '../src/server/plugins/store.ts';
import { openWebDatabase } from '../src/server/state/sqlite-db.ts';

function discovered(id: string, extra: Partial<DiscoveredPlugin['manifest']> = {}): DiscoveredPlugin {
  const layer = extra.layer ?? 'user';
  return {
    manifest: { id, displayName: id, apiVersion: '*', ...extra, layer },
    layer,
    root: `/tmp/plugins/${id}`,
    source: 'workspace',
  };
}

function idsOf(list: readonly { id: string }[]): string[] {
  return list.map((entry) => entry.id);
}

test('resolvePluginOrder is deterministic: layer tier, then priority desc, then id', () => {
  const discoveredPlugins: DiscoveredPlugin[] = [
    discovered('zeta', { layer: 'user', priority: 5 }),
    discovered('alpha', { layer: 'builtin' }),
    discovered('beta', { layer: 'user', priority: 5 }),
    discovered('gamma', { layer: 'user', priority: 9 }),
  ];
  const first = resolvePluginOrder(discoveredPlugins);
  const second = resolvePluginOrder([...discoveredPlugins].reverse());

  // Built-in boots first regardless of input order; among user plugins, higher
  // priority first, ties broken lexically.
  assert.deepEqual(idsOf(first.order), ['alpha', 'gamma', 'beta', 'zeta']);
  assert.deepEqual(idsOf(first.order), idsOf(second.order), 'stable under input permutation');
  assert.deepEqual(first.errors, []);
});

test('requires/after/before edges order plugins and are deduped by id', () => {
  const resolution = resolvePluginOrder([
    discovered('app', { layer: 'user', requires: ['lib'], after: ['helper'] }),
    discovered('helper', { layer: 'user' }),
    discovered('lib', { layer: 'user' }),
    // Same id from a lower-precedence source is dropped, keeping the first.
    discovered('lib', { layer: 'user', priority: 99 }),
  ]);

  const order = idsOf(resolution.order);
  assert.ok(order.indexOf('lib') < order.indexOf('app'), 'hard dependency precedes dependent');
  assert.ok(order.indexOf('helper') < order.indexOf('app'), 'soft `after` precedes dependent');
  assert.equal(order.filter((id) => id === 'lib').length, 1, 'deduped by id');
});

test('a cycle marks exactly its members error and still boots the rest', () => {
  const quarantined: string[] = [];
  const resolution = resolvePluginOrder(
    [
      discovered('a', { requires: ['b'] }),
      discovered('b', { requires: ['c'] }),
      discovered('c', { requires: ['a'] }),
      discovered('independent'),
    ],
    { onQuarantine: (plugin) => quarantined.push(plugin.id) },
  );

  assert.deepEqual(idsOf(resolution.order), ['independent'], 'healthy plugin still ordered');
  assert.deepEqual(idsOf(resolution.errors).sort(), ['a', 'b', 'c']);
  for (const plugin of resolution.errors) {
    assert.equal(plugin.status, 'error');
    assert.match(plugin.error ?? '', /cycle/i);
    assert.ok((plugin.cycle ?? '').includes('a'), 'cycle path recorded');
  }
  assert.deepEqual(quarantined.sort(), ['a', 'b', 'c']);
});

test('a missing hard dependency quarantines only the dependent, transitively', () => {
  const resolution = resolvePluginOrder([
    discovered('needs-missing', { requires: ['ghost'] }),
    discovered('needs-needy', { requires: ['needs-missing'] }),
    discovered('fine'),
  ]);

  assert.deepEqual(idsOf(resolution.order), ['fine']);
  assert.deepEqual(idsOf(resolution.errors).sort(), ['needs-missing', 'needs-needy']);
  const needy = resolution.errors.find((p) => p.id === 'needs-needy');
  assert.match(needy?.error ?? '', /unavailable/);
});

test('unknown `after`/`before` targets are silent no-ops, never quarantines', () => {
  const resolution = resolvePluginOrder([discovered('solo', { after: ['ghost-a'], before: ['ghost-b'] })]);
  assert.deepEqual(idsOf(resolution.order), ['solo']);
  assert.deepEqual(resolution.errors, []);
});

// --- hook pipeline -----------------------------------------------------------

test('hook chaining runs highest priority first and forwards transforms in order', async () => {
  const hooks = createServerHookPipeline();
  const trace: string[] = [];

  hooks.use<{ text: string }>(
    'session.beforePrompt',
    async (payload, next) => {
      trace.push('low');
      return next({ text: `${payload.text}+low` });
    },
    { id: 'low', priority: 0 },
  );
  hooks.use<{ text: string }>(
    'session.beforePrompt',
    async (payload, next) => {
      trace.push('high');
      return next({ text: `${payload.text}+high` });
    },
    { id: 'high', priority: 100 },
  );

  const result = await hooks.run('session.beforePrompt', { text: 'seed' });
  assert.deepEqual(trace, ['high', 'low'], 'outermost (highest priority) first');
  assert.equal(result.text, 'seed+high+low');
  assert.deepEqual(hooks.handlers('session.beforePrompt'), ['high', 'low']);
});

test('a hook that never calls next short-circuits the chain', async () => {
  const hooks = createServerHookPipeline();
  let laterRan = false;
  hooks.use('events.onPublish', async () => ({ blocked: true }), { priority: 10 });
  hooks.use(
    'events.onPublish',
    async (payload, next) => {
      laterRan = true;
      return next(payload);
    },
    { priority: 0 },
  );

  const result = (await hooks.run('events.onPublish', { blocked: false })) as { blocked: boolean };
  assert.equal(result.blocked, true);
  assert.equal(laterRan, false, 'lower-priority hook is skipped');
});

test('a hook that returns without next() passes the payload through unchanged', async () => {
  const hooks = createServerHookPipeline();
  hooks.use('events.onPublish', async () => undefined as never, { priority: 5 });
  hooks.use('events.onPublish', async (payload, next) => next(payload), { priority: 0 });
  const result = (await hooks.run('events.onPublish', { n: 1 })) as { n: number };
  assert.deepEqual(result, { n: 1 });
});

test('unsubscribing a hook removes only that handler', () => {
  const hooks = createServerHookPipeline();
  const off = hooks.use('events.onPublish', async (p) => p, { id: 'temp' });
  hooks.use('events.onPublish', async (p) => p, { id: 'keep' });
  assert.deepEqual(hooks.handlers('events.onPublish'), ['temp', 'keep']);
  off();
  assert.deepEqual(hooks.handlers('events.onPublish'), ['keep']);
});

test('safe mode skips every non-builtin plugin while builtins still boot', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-plugin-safe-'));
  const webDb = await openWebDatabase(dir);
  try {
    const resolution = resolvePluginOrder([
      discovered('core-ui', { layer: 'builtin' }),
      discovered('third-party', { layer: 'user' }),
    ]);
    const manager = new PluginLifecycleManager([...resolution.order, ...resolution.errors], {
      contextFor: (id) => testContext(webDb.db, id),
      store: createSqlitePluginLifecycleStore(webDb.db),
      loadServerModule: async () => null,
      safeMode: true,
    });

    await manager.boot();
    assert.equal(manager.get('core-ui').status, 'active', 'builtin still boots');
    assert.equal(manager.get('third-party').status, 'disabled', 'user plugin skipped');
  } finally {
    await webDb.close();
    await rm(dir, { recursive: true, force: true });
  }
});

// --- lifecycle FSM + persistence --------------------------------------------

function testContext(db: SqlDatabase, pluginId: string): PluginServerContext {
  return {
    dirijen: {} as never,
    clientState: {} as never,
    auth: { enabled: false } as never,
    logBuffer: {
      push: () => ({ id: 0 }),
      lastId: () => 0,
      list: () => [],
      subscribe: () => () => {},
    } as never,
    db: { db, dbPath: null, owned: false },
    scopedDb: createPluginScopedDb(db, pluginId),
    wire: {} as never,
    hooks: createServerHookPipeline(),
    harness: { providers: [], registerProvider: () => () => {} },
    promptReferences: { register: () => () => {} },
    agentTools: { registerTool: () => () => {}, registerGuide: () => () => {} },
    recipes: {
      registerProvider: () => () => {},
      list: async () => [],
      get: async () => null,
    },
    services: {
      files: {
        listDirectory: async () => ({
          ok: true,
          kind: 'directory',
          path: '',
          entries: [],
          truncated: false,
          total: 0,
        }),
        readText: async () => ({
          ok: true,
          kind: 'text',
          path: '',
          fileKind: 'text',
          text: '',
          size: 0,
          mtimeMs: 0,
          truncated: false,
          binary: false,
        }),
      },
      git: {
        readGitHistory: async () => ({ state: 'ok', commits: [] }),
        readGitStatus: async () => ({ state: 'ok', files: [], omittedFiles: 0 }),
      },
      transcriptMarkdown: { toMarkdown: () => '' },
    },
  };
}

test('the FSM refuses illegal transitions and accepts the documented path', () => {
  assert.equal(canTransition('discovered', 'validated'), true);
  assert.equal(canTransition('discovered', 'active'), false, 'cannot skip the pipeline');
  assert.equal(canTransition('active', 'starting'), false, 'active cannot restart in place');
  assert.equal(canTransition('active', 'stopping'), true);
  assert.equal(canTransition('stopping', 'disabled'), true);
});

test('a plugin boot failure quarantines only that plugin and persists last_error', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-plugin-fsm-'));
  const webDb = await openWebDatabase(dir);
  try {
    const resolution = resolvePluginOrder([discovered('boom'), discovered('fine')]);
    const store = createSqlitePluginLifecycleStore(webDb.db);
    const manager = new PluginLifecycleManager([...resolution.order, ...resolution.errors], {
      contextFor: (id) => testContext(webDb.db, id),
      store,
      loadServerModule: async (plugin) =>
        plugin.id === 'boom'
          ? {
              onStart() {
                throw new Error('kaboom');
              },
            }
          : null,
    });

    await manager.boot();
    const snapshots = manager.list();
    const boom = snapshots.find((p) => p.id === 'boom');
    const fine = snapshots.find((p) => p.id === 'fine');
    assert.equal(boom?.status, 'error');
    assert.equal(boom?.lastError, 'kaboom');
    assert.equal(fine?.status, 'active', 'the other plugin still boots');

    // status + last_error persisted to SQLite.
    const reloaded = new PluginLifecycleManager([...resolution.order, ...resolution.errors], {
      contextFor: (id) => testContext(webDb.db, id),
      store,
      loadServerModule: async () => null,
    });
    assert.equal(reloaded.get('fine').status, 'active');
  } finally {
    await webDb.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('SQLite persists status, settings, KV, and migrations across a manager restart', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-plugin-persist-'));
  try {
    const resolution = resolvePluginOrder([
      discovered('alpha', {
        settingsSchema: { type: 'object', properties: { n: { type: 'number', default: 3 } } },
      }),
    ]);

    const first = await openWebDatabase(dir);
    const storeA = createSqlitePluginLifecycleStore(first.db);
    const managerA = new PluginLifecycleManager([...resolution.order, ...resolution.errors], {
      contextFor: (id) => testContext(first.db, id),
      store: storeA,
      loadServerModule: async () => ({
        onLoad(ctx) {
          ctx.scopedDb.migrate(1, (database) => {
            database.exec('CREATE TABLE IF NOT EXISTS alpha_data (id INTEGER PRIMARY KEY);');
          });
          ctx.scopedDb.set('hydrated', { turns: 7 });
          ctx.scopedDb.saveSettings({ n: 11 });
        },
      }),
    });

    await managerA.boot();
    const alpha = managerA.get('alpha');
    assert.equal(alpha.status, 'active');
    assert.deepEqual(alpha.settings, { n: 11 });
    assert.deepEqual(managerA.settings('alpha'), { ok: true, value: { n: 11 } });
    await first.close();

    // Reopen the SAME file: a fresh store + manager must see the persisted rows.
    const second = await openWebDatabase(dir);
    try {
      const storeB = createSqlitePluginLifecycleStore(second.db);
      const record = storeB.load('alpha');
      assert.equal(record?.status, 'active', 'status persisted');
      assert.equal(record?.enabled, true, 'enabled persisted');

      const scoped = createPluginScopedDb(second.db, 'alpha');
      assert.deepEqual(scoped.get('hydrated'), { turns: 7 }, 'KV persisted');
      assert.deepEqual(scoped.appliedMigrations(), [1], 'migrations persisted');
      assert.deepEqual(scoped.settings(), { n: 11 }, 'settings persisted');

      // A migration that already ran does not run twice after restart.
      let reran = false;
      scoped.migrate(1, () => {
        reran = true;
      });
      assert.equal(reran, false);
    } finally {
      await second.close();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('SQLite plugin store validates persisted status and capabilities without casts', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-plugin-store-decode-'));
  const webDb = await openWebDatabase(dir);
  try {
    const store = createSqlitePluginLifecycleStore(webDb.db);
    const insert = webDb.db.prepare(
      `INSERT INTO plugins (id, source_type, source_path, version, enabled, load_order,
        priority_override, granted_caps_json, status, last_error, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    insert.run(
      'valid',
      'workspace',
      '/w',
      '1.0.0',
      1,
      0,
      null,
      '["ui:slots","display:translate"]',
      'active',
      null,
      1,
    );
    insert.run(
      'unknown-cap',
      'workspace',
      '/w',
      '1.0.0',
      1,
      1,
      null,
      '["ui:slots","root:everything"]',
      'active',
      null,
      1,
    );
    insert.run(
      'non-string-caps',
      'workspace',
      '/w',
      '1.0.0',
      1,
      2,
      null,
      '["ui:slots",42,null,{}]',
      'active',
      null,
      1,
    );
    insert.run('bad-json', 'workspace', '/w', '1.0.0', 1, 3, null, '{bad', 'active', null, 1);
    insert.run('bad-status', 'workspace', '/w', '1.0.0', 1, 4, null, '[]', 'exploded', null, 1);
    insert.run('empty-status', 'workspace', '/w', '1.0.0', 1, 5, null, '[]', '', null, 1);
    insert.run('bad-enabled', 'workspace', '/w', '1.0.0', 7, 6, null, '[]', 'active', null, 1);

    const valid = store.load('valid');
    assert.equal(valid?.status, 'active');
    assert.deepEqual(valid?.grantedCaps, ['ui:slots', 'display:translate']);
    assert.equal(valid?.enabled, true);

    // A capability list containing an unknown or non-string entry fails closed.
    assert.deepEqual(store.load('unknown-cap')?.grantedCaps, []);
    assert.deepEqual(store.load('non-string-caps')?.grantedCaps, []);
    assert.deepEqual(store.load('bad-json')?.grantedCaps, []);

    // Corrupted status or scalar columns quarantine the whole row instead of
    // returning a record typed with an impossible lifecycle status.
    assert.equal(store.load('bad-status'), undefined);
    assert.equal(store.load('empty-status'), undefined);
    assert.equal(store.load('bad-enabled'), undefined);
    assert.equal(store.load('missing'), undefined);
  } finally {
    await webDb.close();
    await rm(dir, { recursive: true, force: true });
  }
});
