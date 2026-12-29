/**
 * DIRECT — exercises the managed-directory, plugin/harness storage and SQLite
 * adapter modules against fake FileSystem/SqlDatabase ports:
 *   `packages/web/src/server/shared/managed-dir-storage.ts` (`createManagedDirStorage`),
 *   `packages/web/src/server/harnesses/storage.ts` (`isModuleFile`,
 *   `createFsHarnessStorage`, `userAdaptersDirFromSources`),
 *   `packages/web/src/server/plugins/storage.ts` (`createFsPluginStorage`,
 *   `userPluginsDirFromSources`),
 *   `packages/web/src/server/harnesses/store.ts` (`createSqliteHarnessStore`),
 *   `packages/web/src/server/plugins/store.ts` (`createSqlitePluginLifecycleStore`),
 *   `packages/web/src/server/plugins/scoped-db.ts` (`createPluginScopedDb`).
 *
 * State: `lastCase` selects one of 24 storage/JSON/SQL/migration scenarios;
 * `caseHolds` records the evaluated result; clock pinned to 0.
 * Bounds: managed roots `/root`/null, targets `/root/a`, `/root/../escape`,
 * `/root` itself, sibling `/root2/a`; ids `a`, `../escape`, `dir`; module
 * extensions ts/mjs/cjs/tsx/JSON/txt; sibling assets/manifest present/absent;
 * settings JSON `{a:1}`, malformed `{`, primitive `1`, array; plugin rows
 * valid/disabled/wrong enabled/status/priority/missing; capability JSON valid
 * `["storage:kv","wire:routes"]`, unknown cap, malformed; scoped DB rows for
 * plugin p1/p2 and scope global/session:s1; decoders identity/throw/schema
 * valid/invalid; migration versions 1/2 existing/new/callback throws.
 * Properties: managed storage root resolves base or null; targetFor returns
 * null when root null else `root/id`; assertManaged rejects null root, root
 * itself, and outside/prefix-collision paths with the exact kind message, and
 * returns the resolved child; installDirectory/uninstall reject escapes,
 * uninstall returns false without removal, and valid operations rm/mkdir/cp
 * or rm; harness isModuleFile accepts only ts/mts/mjs/js/cjs/tsx
 * case-insensitively; harness installModule copies the module leaf and only
 * present `assets` (recursive) and `dirijen.adapter.json` siblings;
 * userAdaptersDirFromSources/userPluginsDirFromSources return the first
 * `type:'user'` dir or null; harness row decoding maps enabled 1→true else
 * false, parses valid object settings through valibot `v.record` (array input
 * normalizes to index-keyed record) and falls back `{}` on malformed/primitive
 * JSON; plugin row load skips malformed/missing rows, requires enabled
 * 0/1 and known lifecycle status, maps fields and parses grantedCaps array of
 * known capabilities falling back `[]` on invalid JSON or unknown caps (with
 * warnings); both stores' save writes all columns with boolean 0/1 and JSON
 * strings, remove deletes by primary key; scoped DB defaults scope to global
 * and always constrains plugin_id + scope_key + key so other plugins/scopes are
 * invisible; get/all parse values and apply identity/decoder/schema validation
 * falling back undefined (all omits undefined entries and keys sort ASC);
 * settings returns `{}` when missing/malformed and validates through the
 * optional decoder/schema; set stores `JSON.stringify(value ?? null)`,
 * delete reports changes>0, keys sort ASC; migrate returns false when the
 * plugin/version row exists, otherwise runs DDL + inserts migration atomically
 * with COMMIT and rolls back on callback throw; appliedMigrations sorts ASC;
 * transaction commits and returns result or rolls back/rethrows.
 * Exclusions: real filesystem operations/stat/readdir/cp, SQL parser/engine
 * behavior beyond the targeted statement shapes in the fake DB, valibot issue
 * details, console.warn side effects, SQLite foreign-key cascades beyond
 * delete (state-store model), concurrent writers/locks beyond transaction
 * atomicity.
 */
import * as v from 'valibot';
import {
  createFsHarnessStorage,
  isModuleFile,
  userAdaptersDirFromSources,
} from '../src/server/harnesses/storage.ts';
import { createSqliteHarnessStore } from '../src/server/harnesses/store.ts';
import { createPluginScopedDb } from '../src/server/plugins/scoped-db.ts';
import { userPluginsDirFromSources } from '../src/server/plugins/storage.ts';
import { createSqlitePluginLifecycleStore } from '../src/server/plugins/store.ts';
import { createManagedDirStorage } from '../src/server/shared/managed-dir-storage.ts';

type CaseId =
  | 'managed_root_and_target'
  | 'managed_assert_containment'
  | 'managed_install_directory'
  | 'managed_uninstall'
  | 'harness_is_module_file'
  | 'harness_install_module_siblings'
  | 'user_dir_from_sources'
  | 'harness_store_decode_settings'
  | 'harness_store_load_all_save_remove'
  | 'plugin_row_schema_validation'
  | 'plugin_store_load_malformed_skip'
  | 'plugin_store_caps_parsing'
  | 'plugin_store_enabled_and_fields'
  | 'plugin_store_save_remove'
  | 'scoped_default_scope_and_isolation'
  | 'scoped_get_decode_paths'
  | 'scoped_all_sorted_and_omits_bad'
  | 'scoped_settings_fallback_and_schema'
  | 'scoped_set_delete_keys'
  | 'scoped_migrate_existing_false'
  | 'scoped_migrate_new_commit'
  | 'scoped_migrate_rollback'
  | 'scoped_applied_migrations_sorted'
  | 'scoped_transaction_ok_and_rollback';

let lastCase: CaseId | 'none' = 'none';
let caseHolds = true;

const errorOf = (fn: () => unknown): Error | null => {
  try {
    fn();
    return null;
  } catch (error) {
    return error as Error;
  }
};

const makeFakeFs = (options?: {
  readonly readdir?: readonly string[];
  readonly statExists?: (path: string) => boolean;
}) => {
  const ops: string[] = [];
  const fs = {
    stat: async (path: string) => {
      ops.push(`stat:${path}`);
      const exists = options?.statExists ? options.statExists(path) : false;
      if (!exists) throw new Error('ENOENT');
      return { isFile: () => true };
    },
    rm: async (path: string, opts?: { recursive?: boolean; force?: boolean }) => {
      ops.push(`rm:${path}:${opts?.recursive === true}:${opts?.force === true}`);
    },
    mkdir: async (path: string, opts?: { recursive?: boolean }) => {
      ops.push(`mkdir:${path}:${opts?.recursive === true}`);
    },
    cp: async (source: string, target: string, opts?: { recursive?: boolean }) => {
      ops.push(`cp:${source}->${target}:${opts?.recursive === true}`);
    },
    readdir: async (path: string) => {
      ops.push(`readdir:${path}`);
      return [...(options?.readdir ?? [])];
    },
  };
  return { fs, ops };
};

interface FakeRows {
  harnesses: Array<Record<string, unknown>>;
  plugins: Array<Record<string, unknown>>;
  kv: Array<Record<string, unknown>>;
  settings: Array<Record<string, unknown>>;
  migrations: Array<Record<string, unknown>>;
}

const emptyRows = (): FakeRows => ({
  harnesses: [],
  plugins: [],
  kv: [],
  settings: [],
  migrations: [],
});

const cloneRows = (rows: FakeRows): FakeRows => ({
  harnesses: rows.harnesses.map((row) => ({ ...row })),
  plugins: rows.plugins.map((row) => ({ ...row })),
  kv: rows.kv.map((row) => ({ ...row })),
  settings: rows.settings.map((row) => ({ ...row })),
  migrations: rows.migrations.map((row) => ({ ...row })),
});

const makeFakeDb = (seed?: Partial<FakeRows>) => {
  const rows: FakeRows = { ...emptyRows(), ...(seed ?? {}) };
  let snapshot: FakeRows | null = null;

  const upsert = (
    list: Array<Record<string, unknown>>,
    match: (row: Record<string, unknown>) => boolean,
    next: Record<string, unknown>,
  ) => {
    const index = list.findIndex(match);
    if (index >= 0) list[index] = next;
    else list.push(next);
  };

  const prepare = (sql: string) => {
    return {
      get: (...args: unknown[]) => {
        if (sql.includes('FROM adapter_harnesses') && sql.includes('WHERE id = ?')) {
          const id = String(args[0]);
          return rows.harnesses.find((row) => row['id'] === id);
        }
        if (sql.includes('FROM plugins') && sql.includes('WHERE id = ?')) {
          const id = String(args[0]);
          return rows.plugins.find((row) => row['id'] === id);
        }
        if (sql.includes('SELECT value_json FROM plugin_kv')) {
          const pluginId = String(args[0]);
          const scopeKey = String(args[1]);
          const key = String(args[2]);
          const row = rows.kv.find(
            (item) => item['plugin_id'] === pluginId && item['scope_key'] === scopeKey && item['key'] === key,
          );
          return row === undefined ? undefined : { value_json: row['value_json'] };
        }
        if (sql.includes('SELECT settings_json FROM plugin_settings')) {
          const pluginId = String(args[0]);
          const row = rows.settings.find((item) => item['plugin_id'] === pluginId);
          return row === undefined ? undefined : { settings_json: row['settings_json'] };
        }
        if (sql.includes('SELECT 1 AS present FROM plugin_migrations')) {
          const pluginId = String(args[0]);
          const version = Number(args[1]);
          const row = rows.migrations.find(
            (item) => item['plugin_id'] === pluginId && item['version'] === version,
          );
          return row === undefined ? undefined : { present: 1 };
        }
        return undefined;
      },
      all: (...args: unknown[]) => {
        if (sql.includes('FROM adapter_harnesses') && sql.includes('ORDER BY priority DESC, id')) {
          return [...rows.harnesses].sort((a, b) => {
            const priority = Number(b['priority']) - Number(a['priority']);
            if (priority !== 0) return priority;
            return String(a['id']) < String(b['id']) ? -1 : 1;
          });
        }
        if (sql.includes('SELECT key, value_json FROM plugin_kv')) {
          const pluginId = String(args[0]);
          const scopeKey = String(args[1]);
          return rows.kv
            .filter((item) => item['plugin_id'] === pluginId && item['scope_key'] === scopeKey)
            .sort((a, b) => (String(a['key']) < String(b['key']) ? -1 : 1))
            .map((item) => ({ key: item['key'], value_json: item['value_json'] }));
        }
        if (sql.includes('SELECT key FROM plugin_kv')) {
          const pluginId = String(args[0]);
          const scopeKey = String(args[1]);
          return rows.kv
            .filter((item) => item['plugin_id'] === pluginId && item['scope_key'] === scopeKey)
            .map((item) => ({ key: item['key'] }))
            .sort((a, b) => (String(a['key']) < String(b['key']) ? -1 : 1));
        }
        if (sql.includes('SELECT version FROM plugin_migrations')) {
          const pluginId = String(args[0]);
          return rows.migrations
            .filter((item) => item['plugin_id'] === pluginId)
            .map((item) => ({ version: item['version'] }))
            .sort((a, b) => Number(a['version']) - Number(b['version']));
        }
        return [];
      },
      run: (...args: unknown[]) => {
        if (sql.includes('INSERT INTO adapter_harnesses')) {
          const row = {
            id: args[0],
            enabled: args[1],
            priority: args[2],
            settings_json: args[3],
            package_spec: args[4],
            last_error: args[5],
            updated_at: args[6],
          };
          upsert(rows.harnesses, (item) => item['id'] === row.id, row);
          return { changes: 1 };
        }
        if (sql.includes('DELETE FROM adapter_harnesses')) {
          const id = args[0];
          const before = rows.harnesses.length;
          rows.harnesses = rows.harnesses.filter((item) => item['id'] !== id);
          return { changes: before - rows.harnesses.length };
        }
        if (sql.includes('INSERT INTO plugins')) {
          const row = {
            id: args[0],
            source_type: args[1],
            source_path: args[2],
            version: args[3],
            enabled: args[4],
            load_order: args[5],
            priority_override: args[6],
            granted_caps_json: args[7],
            status: args[8],
            last_error: args[9],
            updated_at: args[10],
          };
          upsert(rows.plugins, (item) => item['id'] === row.id, row);
          return { changes: 1 };
        }
        if (sql.includes('DELETE FROM plugins')) {
          const id = args[0];
          const before = rows.plugins.length;
          rows.plugins = rows.plugins.filter((item) => item['id'] !== id);
          return { changes: before - rows.plugins.length };
        }
        if (sql.includes('INSERT INTO plugin_kv')) {
          const row = {
            plugin_id: args[0],
            scope_key: args[1],
            key: args[2],
            value_json: args[3],
            updated_at: args[4],
          };
          upsert(
            rows.kv,
            (item) =>
              item['plugin_id'] === row.plugin_id &&
              item['scope_key'] === row.scope_key &&
              item['key'] === row.key,
            row,
          );
          return { changes: 1 };
        }
        if (sql.includes('DELETE FROM plugin_kv')) {
          const pluginId = args[0];
          const scopeKey = args[1];
          const key = args[2];
          const before = rows.kv.length;
          rows.kv = rows.kv.filter(
            (item) =>
              !(item['plugin_id'] === pluginId && item['scope_key'] === scopeKey && item['key'] === key),
          );
          return { changes: before - rows.kv.length };
        }
        if (sql.includes('INSERT INTO plugin_settings')) {
          const row = { plugin_id: args[0], settings_json: args[1], updated_at: args[2] };
          upsert(rows.settings, (item) => item['plugin_id'] === row.plugin_id, row);
          return { changes: 1 };
        }
        if (sql.includes('INSERT INTO plugin_migrations')) {
          rows.migrations.push({ plugin_id: args[0], version: args[1], applied_at: args[2] });
          return { changes: 1 };
        }
        return { changes: 0 };
      },
    };
  };

  const exec = (sql: string) => {
    if (sql.includes('BEGIN IMMEDIATE')) snapshot = cloneRows(rows);
    else if (sql.includes('COMMIT')) snapshot = null;
    else if (sql.includes('ROLLBACK') && snapshot !== null) {
      rows.harnesses = snapshot.harnesses;
      rows.plugins = snapshot.plugins;
      rows.kv = snapshot.kv;
      rows.settings = snapshot.settings;
      rows.migrations = snapshot.migrations;
      snapshot = null;
    }
  };

  return { db: { prepare, exec } as never, rows };
};

const pluginRow = (overrides?: Record<string, unknown>): Record<string, unknown> => ({
  id: 'p1',
  source_type: 'user',
  source_path: '/p',
  version: '1',
  enabled: 1,
  load_order: 0,
  priority_override: null,
  granted_caps_json: '[]',
  status: 'active',
  last_error: null,
  updated_at: 1,
  ...(overrides ?? {}),
});

const evaluate = async (id: CaseId): Promise<boolean> => {
  Date.now = () => 0;
  if (id === 'managed_root_and_target') {
    const fake = makeFakeFs();
    const managed = createManagedDirStorage('/root', 'plugin', fake.fs as never);
    const none = createManagedDirStorage(null, 'plugin', fake.fs as never);
    return (
      managed.root === '/root' &&
      managed.targetFor('plug') === '/root/plug' &&
      none.root === null &&
      none.targetFor('plug') === null
    );
  }
  if (id === 'managed_assert_containment') {
    const fake = makeFakeFs();
    const managed = createManagedDirStorage('/root', 'adapter', fake.fs as never);
    const self = errorOf(() => managed.assertManaged('/root'));
    const prefix = errorOf(() => managed.assertManaged('/root2/a'));
    const escaped = errorOf(() => managed.assertManaged('/root/../etc'));
    const ok = managed.assertManaged('/root/a/b');
    const nullRoot = createManagedDirStorage(null, 'adapter', fake.fs as never);
    const nullErr = errorOf(() => nullRoot.assertManaged('/root/a'));
    return (
      self !== null &&
      self.message === "'/root' is not inside the managed adapter directory" &&
      prefix !== null &&
      escaped !== null &&
      nullErr !== null &&
      ok === '/root/a/b'
    );
  }
  if (id === 'managed_install_directory') {
    const fake = makeFakeFs();
    const managed = createManagedDirStorage('/root', 'plugin', fake.fs as never);
    await managed.installDirectory('/src', '/root/a');
    const okOps = fake.ops.join('|');
    const beforeEscape = fake.ops.length;
    const escaped = errorOf(() => managed.assertManaged('/root/../a'));
    return (
      okOps === 'rm:/root/a:true:true|mkdir:/root/a:true|cp:/src->/root/a:true' &&
      escaped !== null &&
      fake.ops.length === beforeEscape
    );
  }
  if (id === 'managed_uninstall') {
    const fake = makeFakeFs();
    const managed = createManagedDirStorage('/root', 'plugin', fake.fs as never);
    const ok = await managed.uninstall('/root/a');
    const okOps = fake.ops.join('|');
    const before = fake.ops.length;
    const self = await managed.uninstall('/root');
    const sibling = await managed.uninstall('/root2/a');
    const outside = await managed.uninstall('/etc/a');
    return (
      ok && okOps === 'rm:/root/a:true:true' && !self && !sibling && !outside && fake.ops.length === before
    );
  }
  if (id === 'harness_is_module_file') {
    return (
      isModuleFile('/a.ts') &&
      isModuleFile('/A.MJS') &&
      isModuleFile('/x.cjs') &&
      isModuleFile('/x.tsx') &&
      !isModuleFile('/a.json') &&
      !isModuleFile('/a.txt')
    );
  }
  if (id === 'harness_install_module_siblings') {
    const fake = makeFakeFs({ readdir: ['assets', 'dirijen.adapter.json', 'README.md'] });
    const storage = createFsHarnessStorage('/root', fake.fs as never);
    await storage.installModule('/pkg/mod.ts', '/root/a');
    const copied = fake.ops.filter((op) => op.startsWith('cp:')).join('|');
    const absentFake = makeFakeFs({ readdir: ['other'] });
    const absentStorage = createFsHarnessStorage('/root', absentFake.fs as never);
    await absentStorage.installModule('/pkg/mod.ts', '/root/b');
    const absentCopied = absentFake.ops.filter((op) => op.startsWith('cp:')).join('|');
    return (
      copied ===
        'cp:/pkg/mod.ts->/root/a/mod.ts:false|cp:/pkg/assets->/root/a/assets:true|cp:/pkg/dirijen.adapter.json->/root/a/dirijen.adapter.json:false' &&
      absentCopied === 'cp:/pkg/mod.ts->/root/b/mod.ts:false'
    );
  }
  if (id === 'user_dir_from_sources') {
    const sources = [
      { type: 'workspace', dir: '/w' },
      { type: 'user', dir: '/u' },
      { type: 'user', dir: '/u2' },
    ];
    return (
      userAdaptersDirFromSources(sources) === '/u' &&
      userAdaptersDirFromSources([{ type: 'workspace', dir: '/w' }]) === null &&
      userAdaptersDirFromSources([]) === null &&
      userPluginsDirFromSources(sources as never) === '/u' &&
      userPluginsDirFromSources([{ type: 'workspace', dir: '/w' }] as never) === null &&
      userPluginsDirFromSources([] as never) === null
    );
  }
  if (id === 'harness_store_decode_settings') {
    const fake = makeFakeDb({
      harnesses: [
        {
          id: 'a',
          enabled: 1,
          priority: 16,
          settings_json: '{"a":1}',
          package_spec: null,
          last_error: null,
          updated_at: 5,
        },
        {
          id: 'b',
          enabled: 0,
          priority: 2,
          settings_json: '{',
          package_spec: null,
          last_error: null,
          updated_at: 5,
        },
        {
          id: 'c',
          enabled: 1,
          priority: 3,
          settings_json: '1',
          package_spec: null,
          last_error: null,
          updated_at: 5,
        },
        {
          id: 'd',
          enabled: 1,
          priority: 4,
          settings_json: '[1]',
          package_spec: null,
          last_error: null,
          updated_at: 5,
        },
      ],
    });
    const store = createSqliteHarnessStore(fake.db);
    const a = store.load('a');
    const b = store.load('b');
    const c = store.load('c');
    const d = store.load('d');
    return (
      a !== undefined &&
      (a.settings as { a: number }).a === 1 &&
      b !== undefined &&
      Object.keys(b.settings).length === 0 &&
      c !== undefined &&
      Object.keys(c.settings).length === 0 &&
      d !== undefined &&
      (d.settings as { '0': number })['0'] === 1
    );
  }
  if (id === 'harness_store_load_all_save_remove') {
    const fake = makeFakeDb({
      harnesses: [
        {
          id: 'a',
          enabled: 1,
          priority: 16,
          settings_json: '{"s":1}',
          package_spec: null,
          last_error: null,
          updated_at: 5,
        },
        {
          id: 'b',
          enabled: 0,
          priority: 2,
          settings_json: '{',
          package_spec: '@x/y',
          last_error: 'e',
          updated_at: 7,
        },
      ],
    });
    const store = createSqliteHarnessStore(fake.db);
    const all = store.all();
    const saved = store.save({
      id: 'c',
      enabled: true,
      priority: 20,
      settings: { s: 2 },
      packageSpec: '@p/q',
      lastError: null,
      updatedAt: 9,
    } as never);
    const cRow = fake.rows.harnesses.find((row) => row['id'] === 'c');
    const loadedC = store.load('c');
    store.remove('a');
    const afterRemove = store
      .all()
      .map((item) => item.id)
      .join(',');
    return (
      all[0]?.id === 'a' &&
      all[0]?.enabled === true &&
      all[1]?.enabled === false &&
      all[1]?.packageSpec === '@x/y' &&
      all[1]?.lastError === 'e' &&
      all[1]?.updatedAt === 7 &&
      Object.keys(all[1]?.settings ?? {}).length === 0 &&
      cRow !== undefined &&
      cRow['enabled'] === 1 &&
      cRow['settings_json'] === '{"s":2}' &&
      cRow['package_spec'] === '@p/q' &&
      loadedC?.priority === 20 &&
      afterRemove === 'c,b' &&
      saved === undefined
    );
  }
  if (id === 'plugin_row_schema_validation') {
    const fake = makeFakeDb({
      plugins: [
        pluginRow(),
        pluginRow({ id: 'bad_enabled', enabled: 2 }),
        pluginRow({ id: 'bad_status', status: 'bogus' }),
        pluginRow({ id: 'bad_priority', priority_override: 'high' }),
        pluginRow({ id: 'bad_error', last_error: 7 }),
        pluginRow({ id: 'bad_updated', updated_at: undefined }),
      ],
    });
    const store = createSqlitePluginLifecycleStore(fake.db);
    const ok = store.load('p1');
    return (
      ok !== undefined &&
      ok.id === 'p1' &&
      ok.sourceType === 'user' &&
      ok.enabled === true &&
      ok.status === 'active' &&
      store.load('bad_enabled') === undefined &&
      store.load('bad_status') === undefined &&
      store.load('bad_priority') === undefined &&
      store.load('bad_error') === undefined &&
      store.load('bad_updated') === undefined &&
      store.load('missing') === undefined
    );
  }
  if (id === 'plugin_store_load_malformed_skip') {
    const fake = makeFakeDb({
      plugins: [pluginRow({ id: 'p1' }), pluginRow({ id: 'p2', status: 'bogus' })],
    });
    const store = createSqlitePluginLifecycleStore(fake.db);
    return (
      store.load('p1')?.id === 'p1' && store.load('p2') === undefined && store.load('none') === undefined
    );
  }
  if (id === 'plugin_store_caps_parsing') {
    const fake = makeFakeDb({
      plugins: [
        pluginRow({ id: 'good', granted_caps_json: '["storage:kv","wire:routes"]' }),
        pluginRow({ id: 'unknown', granted_caps_json: '["storage:kv","bogus"]' }),
        pluginRow({ id: 'malformed', granted_caps_json: '{' }),
        pluginRow({ id: 'notarray', granted_caps_json: '"storage:kv"' }),
      ],
    });
    const store = createSqlitePluginLifecycleStore(fake.db);
    return (
      store.load('good')?.grantedCaps.join(',') === 'storage:kv,wire:routes' &&
      store.load('unknown')?.grantedCaps.length === 0 &&
      store.load('malformed')?.grantedCaps.length === 0 &&
      store.load('notarray')?.grantedCaps.length === 0
    );
  }
  if (id === 'plugin_store_enabled_and_fields') {
    const fake = makeFakeDb({
      plugins: [
        pluginRow({
          id: 'p',
          enabled: 1,
          load_order: 3,
          priority_override: 5,
          granted_caps_json: '["storage:kv"]',
          status: 'active',
          last_error: null,
          updated_at: 9,
        }),
        pluginRow({
          id: 'd',
          enabled: 0,
          load_order: 3,
          priority_override: null,
          granted_caps_json: '[]',
          status: 'disabled',
          last_error: 'bad',
          updated_at: 9,
        }),
      ],
    });
    const store = createSqlitePluginLifecycleStore(fake.db);
    const rec = store.load('p');
    const disabled = store.load('d');
    return (
      rec !== undefined &&
      rec.enabled === true &&
      rec.loadOrder === 3 &&
      rec.priorityOverride === 5 &&
      rec.grantedCaps.join(',') === 'storage:kv' &&
      disabled !== undefined &&
      disabled.enabled === false &&
      disabled.status === 'disabled' &&
      disabled.lastError === 'bad'
    );
  }
  if (id === 'plugin_store_save_remove') {
    const fake = makeFakeDb();
    const store = createSqlitePluginLifecycleStore(fake.db);
    store.save({
      id: 'p1',
      sourceType: 'user',
      sourcePath: '/p',
      version: '1',
      enabled: true,
      loadOrder: 3,
      priorityOverride: null,
      grantedCaps: ['storage:kv'],
      status: 'active',
      lastError: null,
      updatedAt: 9,
    } as never);
    const row = fake.rows.plugins.find((item) => item['id'] === 'p1');
    const loaded = store.load('p1');
    store.remove('p1');
    return (
      row !== undefined &&
      row['enabled'] === 1 &&
      row['priority_override'] === null &&
      row['granted_caps_json'] === '["storage:kv"]' &&
      row['source_type'] === 'user' &&
      loaded !== undefined &&
      loaded.enabled === true &&
      loaded.grantedCaps.join(',') === 'storage:kv' &&
      store.load('p1') === undefined
    );
  }
  if (id === 'scoped_default_scope_and_isolation') {
    const fake = makeFakeDb({
      kv: [
        { plugin_id: 'p1', scope_key: 'global', key: 'k', value_json: '"one"' },
        { plugin_id: 'p1', scope_key: 'session:s1', key: 'k', value_json: '"two"' },
        { plugin_id: 'p2', scope_key: 'global', key: 'k', value_json: '"other"' },
      ],
    });
    const p1 = createPluginScopedDb(fake.db, 'p1');
    const p2 = createPluginScopedDb(fake.db, 'p2');
    const p3 = createPluginScopedDb(fake.db, 'p3');
    return (
      p1.get('k') === 'one' &&
      p1.get('k', 'global') === 'one' &&
      p1.get('k', 'session:s1') === 'two' &&
      p2.get('k') === 'other' &&
      p3.get('k') === undefined &&
      p1.get('missing') === undefined
    );
  }
  if (id === 'scoped_get_decode_paths') {
    const fake = makeFakeDb({
      kv: [
        { plugin_id: 'p1', scope_key: 'global', key: 'good', value_json: '{"a":1}' },
        { plugin_id: 'p1', scope_key: 'global', key: 'bad', value_json: '{' },
        { plugin_id: 'p1', scope_key: 'global', key: 'num', value_json: '5' },
        { plugin_id: 'p1', scope_key: 'global', key: 'str', value_json: '"x"' },
      ],
    });
    const scoped = createPluginScopedDb(fake.db, 'p1');
    const decoder = (value: unknown): string => `${String(value)}!`;
    const thrower = (_value: unknown): number => {
      throw new Error('decode failed');
    };
    const numSchema = v.number();
    const objSchema = v.object({ a: v.number() });
    return (
      (scoped.get('good') as { a: number }).a === 1 &&
      scoped.get('bad') === undefined &&
      scoped.get('missing') === undefined &&
      scoped.get('num', undefined, decoder) === '5!' &&
      scoped.get('num', undefined, thrower) === undefined &&
      scoped.get('missing', undefined, decoder) === undefined &&
      scoped.get('num', undefined, numSchema as never) === 5 &&
      scoped.get('str', undefined, numSchema as never) === undefined &&
      (scoped.get('good', undefined, objSchema as never) as unknown as { a: number }).a === 1 &&
      scoped.get('str', undefined, objSchema as never) === undefined
    );
  }
  if (id === 'scoped_all_sorted_and_omits_bad') {
    const fake = makeFakeDb({
      kv: [
        { plugin_id: 'p1', scope_key: 'global', key: 'b', value_json: '2' },
        { plugin_id: 'p1', scope_key: 'global', key: 'a', value_json: '1' },
        { plugin_id: 'p1', scope_key: 'global', key: 'c', value_json: '{' },
      ],
    });
    const scoped = createPluginScopedDb(fake.db, 'p1');
    const all = scoped.all();
    return Object.keys(all).join(',') === 'a,b' && all['a'] === 1 && all['b'] === 2 && !('c' in all);
  }
  if (id === 'scoped_settings_fallback_and_schema') {
    const make = (settings?: string) =>
      createPluginScopedDb(
        makeFakeDb({
          settings:
            settings === undefined ? [] : [{ plugin_id: 'p1', settings_json: settings, updated_at: 0 }],
        }).db,
        'p1',
      );
    const numSchema = v.number();
    const none = make();
    const bad = make('{');
    const valid = make('{"a":1}');
    const primitive = make('1');
    const obj = make('{"a":1}');
    return (
      Object.keys(none.settings() as object).length === 0 &&
      Object.keys(bad.settings() as object).length === 0 &&
      (valid.settings() as { a: number }).a === 1 &&
      valid.settings(numSchema as never) === undefined &&
      primitive.settings(numSchema as never) === 1 &&
      (obj.settings(v.object({ a: v.number() }) as never) as unknown as { a: number }).a === 1
    );
  }
  if (id === 'scoped_set_delete_keys') {
    const fake = makeFakeDb();
    const scoped = createPluginScopedDb(fake.db, 'p1');
    scoped.set('u', undefined);
    const rawU = fake.rows.kv.find((row) => row['key'] === 'u')?.['value_json'];
    scoped.set('z', 0);
    scoped.set('a', { a: 1 }, 'session:s1');
    const keysGlobal = scoped.keys().join(',');
    const keysSession = scoped.keys('session:s1').join(',');
    const delHit = scoped.delete('u');
    const delMiss = scoped.delete('u');
    return (
      rawU === 'null' &&
      scoped.get('z') === 0 &&
      (scoped.get('a', 'session:s1') as { a: number }).a === 1 &&
      keysGlobal === 'u,z' &&
      keysSession === 'a' &&
      delHit === true &&
      delMiss === false &&
      scoped.get('u') === undefined
    );
  }
  if (id === 'scoped_migrate_existing_false') {
    const fake = makeFakeDb({
      migrations: [{ plugin_id: 'p1', version: 1, applied_at: 0 }],
    });
    const scoped = createPluginScopedDb(fake.db, 'p1');
    let ran = false;
    const result = scoped.migrate(1, () => {
      ran = true;
    });
    return result === false && !ran && scoped.appliedMigrations().join(',') === '1';
  }
  if (id === 'scoped_migrate_new_commit') {
    const fake = makeFakeDb();
    const scoped = createPluginScopedDb(fake.db, 'p1');
    let ran = false;
    const first = scoped.migrate(1, () => {
      ran = true;
    });
    const second = scoped.migrate(1, () => {
      ran = true;
    });
    return first && ran && !second && scoped.appliedMigrations().join(',') === '1';
  }
  if (id === 'scoped_migrate_rollback') {
    const fake = makeFakeDb({
      migrations: [{ plugin_id: 'p1', version: 1, applied_at: 0 }],
    });
    const scoped = createPluginScopedDb(fake.db, 'p1');
    const thrown = errorOf(() =>
      scoped.migrate(2, (db) => {
        (db as { prepare: (sql: string) => { run: (...args: unknown[]) => unknown } })
          .prepare(
            'INSERT INTO plugin_kv (plugin_id, scope_key, key, value_json, updated_at) VALUES (?, ?, ?, ?, ?)',
          )
          .run('p1', 'global', 'tmp', '1', 0);
        throw new Error('callback failed');
      }),
    );
    return (
      thrown !== null &&
      thrown.message === 'callback failed' &&
      scoped.appliedMigrations().join(',') === '1' &&
      scoped.get('tmp') === undefined
    );
  }
  if (id === 'scoped_applied_migrations_sorted') {
    const fake = makeFakeDb({
      migrations: [
        { plugin_id: 'p1', version: 3, applied_at: 0 },
        { plugin_id: 'p1', version: 1, applied_at: 0 },
        { plugin_id: 'p1', version: 2, applied_at: 0 },
      ],
    });
    const scoped = createPluginScopedDb(fake.db, 'p1');
    return scoped.appliedMigrations().join(',') === '1,2,3';
  }
  if (id === 'scoped_transaction_ok_and_rollback') {
    const fake = makeFakeDb();
    const scoped = createPluginScopedDb(fake.db, 'p1');
    const ok = scoped.transaction(() => {
      scoped.set('k', 'v');
      return 7;
    });
    const afterOk = scoped.get('k') === 'v';
    const rolled = errorOf(() =>
      scoped.transaction(() => {
        scoped.set('k', 'changed');
        scoped.set('other', 1);
        throw new Error('fail');
      }),
    );
    return (
      ok === 7 && afterOk && rolled !== null && scoped.get('k') === 'v' && scoped.get('other') === undefined
    );
  }
  return true;
};

export const checkManagedStorageCase = async (id: CaseId) => {
  lastCase = id;
  caseHolds = await evaluate(id);
};

export const managedStorageCasesHold = () => lastCase === 'none' || caseHolds;
