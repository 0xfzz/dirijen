/**
 * Per-plugin scoped SQLite access (PRD §8.1).
 *
 * A plugin never opens its own connection: the kernel hands it a `PluginScopedDb`
 * bound to its id, exposing namespaced KV (`plugin_kv`), hydrated settings
 * (`plugin_settings`), and versioned migrations (`plugin_migrations`). The
 * KV/settings statements are parameterised and constrained by `plugin_id`, so a
 * plugin cannot read or write another plugin's rows through them.
 *
 * `migrate` is the one method that reaches past the namespace: it runs the
 * plugin's DDL against the shared kernel handle so a plugin can create its own
 * `plugin_<id>_*` tables. That is deliberate, and it is capability-gated
 * (`db:own-tables`, grantable only from a host-trusted source); the same
 * capability gates the raw `ctx.db` handle.
 */

import type { DatabaseSync } from 'node:sqlite';
import type { PluginKvScope, PluginScopedDb } from '@dirijen/web-sdk/server';

function parseJson<T>(raw: string | null | undefined, fallback: T): T {
  if (raw === null || raw === undefined) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function createPluginScopedDb(db: DatabaseSync, pluginId: string): PluginScopedDb {
  const scope = (value: PluginKvScope | undefined): string => value ?? 'global';

  return {
    pluginId,

    get<T = unknown>(key: string, scopeKey?: PluginKvScope): T | undefined {
      const row = db
        .prepare('SELECT value_json FROM plugin_kv WHERE plugin_id = ? AND scope_key = ? AND key = ?')
        .get(pluginId, scope(scopeKey), key) as { value_json: string } | undefined;
      return row ? parseJson<T>(row.value_json, undefined as T) : undefined;
    },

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

    all<T = unknown>(scopeKey?: PluginKvScope): Record<string, T> {
      const rows = db
        .prepare(
          'SELECT key, value_json FROM plugin_kv WHERE plugin_id = ? AND scope_key = ? ORDER BY key ASC',
        )
        .all(pluginId, scope(scopeKey)) as Array<{ key: string; value_json: string }>;
      const out: Record<string, T> = {};
      for (const row of rows) out[row.key] = parseJson<T>(row.value_json, undefined as T);
      return out;
    },

    settings<T = unknown>(): T {
      const row = db.prepare('SELECT settings_json FROM plugin_settings WHERE plugin_id = ?').get(pluginId) as
        | { settings_json: string }
        | undefined;
      return parseJson<T>(row?.settings_json, {} as T);
    },

    saveSettings(settings: unknown): void {
      db.prepare(
        `INSERT INTO plugin_settings (plugin_id, settings_json, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(plugin_id) DO UPDATE SET
           settings_json = excluded.settings_json,
           updated_at = excluded.updated_at`,
      ).run(pluginId, JSON.stringify(settings ?? {}), Date.now());
    },

    migrate(version: number, run: (database: DatabaseSync) => void): boolean {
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
