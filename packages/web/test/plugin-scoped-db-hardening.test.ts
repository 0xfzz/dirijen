import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import * as v from 'valibot';
import { createPluginScopedDb } from '../src/server/plugins/scoped-db.ts';
import { openWebDatabase } from '../src/server/state/sqlite-db.ts';

test('plugin scoped DB decodes KV/settings through schemas and rejects malformed rows', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-scoped-db-decode-'));
  const webDb = await openWebDatabase(dir);
  t.after(async () => {
    await webDb.close();
    await rm(dir, { recursive: true, force: true });
  });
  webDb.db
    .prepare(
      `INSERT INTO plugins (id, source_type, source_path, version, enabled, load_order, priority_override, granted_caps_json, status, last_error, updated_at)
       VALUES ('decode-plugin', 'workspace', '/w', '1.0.0', 1, 0, NULL, '{}', 'active', NULL, 1)`,
    )
    .run();
  const scoped = createPluginScopedDb(webDb.db, 'decode-plugin');

  const countsSchema = v.array(v.number());
  scoped.set('counts', [1, 2, 3]);
  assert.deepEqual(scoped.get('counts'), [1, 2, 3]);
  assert.deepEqual(scoped.get('counts', undefined, countsSchema), [1, 2, 3]);
  assert.equal(
    scoped.get('counts', undefined, (value) => (Array.isArray(value) ? value.length : undefined)),
    3,
  );
  assert.equal(scoped.get('missing', undefined, countsSchema), undefined);

  scoped.set('wrong-shape', { rows: 'not-array' });
  assert.deepEqual(scoped.get('wrong-shape'), { rows: 'not-array' });
  assert.equal(scoped.get('wrong-shape', undefined, countsSchema), undefined);
  assert.equal(
    scoped.get('wrong-shape', undefined, (value) => (Array.isArray(value) ? value.length : undefined)),
    undefined,
  );

  // Malformed JSON rows fall back to undefined and are skipped by all().
  webDb.db
    .prepare(
      `INSERT INTO plugin_kv (plugin_id, scope_key, key, value_json, updated_at)
       VALUES (?, 'global', 'corrupt', '{not-json', ?)`,
    )
    .run('decode-plugin', Date.now());
  assert.equal(scoped.get('corrupt', 'global'), undefined);
  assert.equal(scoped.get('corrupt', 'global', countsSchema), undefined);
  assert.deepEqual(scoped.all('global'), {
    counts: [1, 2, 3],
    'wrong-shape': { rows: 'not-array' },
  });
  assert.deepEqual(scoped.all('global', countsSchema), { counts: [1, 2, 3] });
  const decoderAll = scoped.all('global', (value) => (Array.isArray(value) ? value.length : undefined));
  assert.deepEqual(decoderAll, { counts: 3 });

  // Settings: schema-typed reads validate; corrupt persisted JSON falls back to {}.
  scoped.saveSettings({ enabled: true, count: 2 });
  assert.deepEqual(scoped.settings(), { enabled: true, count: 2 });
  const settingsSchema = v.object({ enabled: v.boolean(), count: v.number() });
  assert.deepEqual(scoped.settings(settingsSchema), { enabled: true, count: 2 });
  assert.equal(scoped.settings(v.object({ enabled: v.string() })), undefined);
  assert.equal(
    scoped.settings((value) =>
      typeof value === 'object' && value !== null && !Array.isArray(value)
        ? Reflect.get(value, 'count')
        : undefined,
    ),
    2,
  );

  webDb.db
    .prepare(`UPDATE plugin_settings SET settings_json = '{not-json' WHERE plugin_id = ?`)
    .run('decode-plugin');
  assert.deepEqual(scoped.settings(), {});
  assert.equal(scoped.settings(settingsSchema), undefined);
});
