/**
 * Per-plugin scoped SQLite access (PRD §8.1).
 *
 * A plugin never opens its own connection: the kernel hands it a `PluginScopedDb`
 * bound to its id, exposing namespaced KV (`plugin_kv`), hydrated settings
 * (`plugin_settings`), and versioned migrations (`plugin_migrations`). The
 * KV/settings statements are parameterised and constrained by `plugin_id`, so a
 * plugin cannot read or write another plugin's rows through them.
 *
 * Persisted JSON is untrusted. Untyped reads return `unknown`; typed reads must
 * pass a Valibot schema or decoder, and malformed values fall back to
 * `undefined` (or `{}` for settings) instead of being cast to a caller's type.
 *
 * `migrate` is the one method that reaches past the namespace: it runs the
 * plugin's DDL against the shared kernel handle so a plugin can create its own
 * `plugin_<id>_*` tables. That is deliberate, and it is capability-gated
 * (`db:own-tables`, grantable only from a host-trusted source); the same
 * capability gates the raw `ctx.db` handle.
 */

import type {
  PluginKvDecoder,
  PluginKvSchema,
  PluginKvScope,
  PluginScopedDb,
  SqlDatabase,
} from '@dirijen/web-sdk/server';
import * as v from 'valibot';

type KvReadSpec = PluginKvSchema | PluginKvDecoder<unknown>;

function parseJsonUnknown(raw: string | null | undefined): unknown {
  if (raw === null || raw === undefined) return undefined;
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed;
  } catch {
    return undefined;
  }
}

function readThroughSpec(value: unknown, spec?: KvReadSpec): unknown {
  if (spec === undefined || value === undefined) return value;
  if (typeof spec === 'function') {
    try {
      return spec(value);
    } catch {
      return undefined;
    }
  }
  const parsed = v.safeParse(spec, value);
  return parsed.success ? parsed.output : undefined;
}

export function createPluginScopedDb(db: SqlDatabase, pluginId: string): PluginScopedDb {
  const scope = (value: PluginKvScope | undefined): string => value ?? 'global';

  function get(key: string, scopeKey?: PluginKvScope): unknown;
  function get<TSchema extends PluginKvSchema>(
    key: string,
    scopeKey: PluginKvScope | undefined,
    schema: TSchema,
  ): v.InferOutput<TSchema> | undefined;
  function get<T>(
    key: string,
    scopeKey: PluginKvScope | undefined,
    decode: PluginKvDecoder<T>,
  ): T | undefined;
  function get(key: string, scopeKey?: PluginKvScope, spec?: KvReadSpec): unknown {
    const row = db
      .prepare('SELECT value_json FROM plugin_kv WHERE plugin_id = ? AND scope_key = ? AND key = ?')
      .get(pluginId, scope(scopeKey), key) as { value_json: string } | undefined;
    return row ? readThroughSpec(parseJsonUnknown(row.value_json), spec) : undefined;
  }

  function all(scopeKey?: PluginKvScope): Record<string, unknown>;
  function all<TSchema extends PluginKvSchema>(
    scopeKey: PluginKvScope | undefined,
    schema: TSchema,
  ): Record<string, v.InferOutput<TSchema>>;
  function all<T>(scopeKey: PluginKvScope | undefined, decode: PluginKvDecoder<T>): Record<string, T>;
  function all(scopeKey?: PluginKvScope, spec?: KvReadSpec): Record<string, unknown> {
    const rows = db
      .prepare('SELECT key, value_json FROM plugin_kv WHERE plugin_id = ? AND scope_key = ? ORDER BY key ASC')
      .all(pluginId, scope(scopeKey)) as Array<{ key: string; value_json: string }>;
    const out: Record<string, unknown> = {};
    for (const row of rows) {
      const decoded = readThroughSpec(parseJsonUnknown(row.value_json), spec);
      if (decoded !== undefined) out[row.key] = decoded;
    }
    return out;
  }

  function settings(): unknown;
  function settings<TSchema extends PluginKvSchema>(schema: TSchema): v.InferOutput<TSchema> | undefined;
  function settings<T>(decode: PluginKvDecoder<T>): T | undefined;
  function settings(spec?: KvReadSpec): unknown {
    const row = db.prepare('SELECT settings_json FROM plugin_settings WHERE plugin_id = ?').get(pluginId) as
      | { settings_json: string }
      | undefined;
    const raw = row === undefined ? undefined : parseJsonUnknown(row.settings_json);
    const value = raw === undefined ? {} : raw;
    return spec === undefined ? value : readThroughSpec(value, spec);
  }

  return {
    pluginId,

    get,

    set(key: string, value: unknown, scopeKey?: PluginKvScope): void {
      db.prepare(
        `INSERT INTO plugin_kv (plugin_id, scope_key, key, value_json, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(plugin_id, scope_key, key) DO UPDATE SET
           value_json = excluded.value_json,
           updated_at = excluded.updated_at`,
      ).run(pluginId, scope(scopeKey), key, JSON.stringify(value ?? null), Date.now());
    },

    delete(key: string, scopeKey?: PluginKvScope): boolean {
      const result = db
        .prepare('DELETE FROM plugin_kv WHERE plugin_id = ? AND scope_key = ? AND key = ?')
        .run(pluginId, scope(scopeKey), key);
      return Number(result.changes) > 0;
    },

    keys(scopeKey?: PluginKvScope): string[] {
      const rows = db
        .prepare('SELECT key FROM plugin_kv WHERE plugin_id = ? AND scope_key = ? ORDER BY key ASC')
        .all(pluginId, scope(scopeKey)) as Array<{ key: string }>;
      return rows.map((row) => row.key);
    },

    all,

    settings,

    saveSettings(settings: unknown): void {
      db.prepare(
        `INSERT INTO plugin_settings (plugin_id, settings_json, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(plugin_id) DO UPDATE SET
           settings_json = excluded.settings_json,
           updated_at = excluded.updated_at`,
      ).run(pluginId, JSON.stringify(settings ?? {}), Date.now());
    },

    migrate(version: number, run: (database: SqlDatabase) => void): boolean {
      const existing = db
        .prepare('SELECT 1 AS present FROM plugin_migrations WHERE plugin_id = ? AND version = ?')
        .get(pluginId, version) as { present: number } | undefined;
      if (existing) return false;

      db.exec('BEGIN IMMEDIATE;');
      try {
        run(db);
        db.prepare('INSERT INTO plugin_migrations (plugin_id, version, applied_at) VALUES (?, ?, ?)').run(
          pluginId,
          version,
          Date.now(),
        );
        db.exec('COMMIT;');
      } catch (error) {
        db.exec('ROLLBACK;');
        throw error;
      }
      return true;
    },

    appliedMigrations(): number[] {
      const rows = db
        .prepare('SELECT version FROM plugin_migrations WHERE plugin_id = ? ORDER BY version ASC')
        .all(pluginId) as Array<{ version: number }>;
      return rows.map((row) => row.version);
    },

    transaction<T>(fn: () => T): T {
      db.exec('BEGIN IMMEDIATE;');
      try {
        const result = fn();
        db.exec('COMMIT;');
        return result;
      } catch (error) {
        db.exec('ROLLBACK;');
        throw error;
      }
    },
  };
}
