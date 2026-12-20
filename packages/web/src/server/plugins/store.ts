/**
 * SQLite-backed `PluginLifecycleStore` for the `plugins` table (PRD §8.1).
 *
 * One row per plugin id holding the persisted lifecycle picture: source,
 * version, enable flag, load order, priority override, granted capabilities,
 * current status, and the last error. The lifecycle manager is the only writer;
 * `/api/plugins/*` reads through it.
 */

import { PLUGIN_CAPABILITIES, PLUGIN_LIFECYCLE_STATES, type PluginCapability } from '@dirijen/web-sdk';
import type { PluginLifecycleStore, SqlDatabase } from '@dirijen/web-sdk/server';
import * as v from 'valibot';

const PluginRowSchema = v.object({
  id: v.string(),
  source_type: v.string(),
  source_path: v.string(),
  version: v.string(),
  enabled: v.picklist([0, 1]),
  load_order: v.number(),
  priority_override: v.nullable(v.number()),
  granted_caps_json: v.string(),
  status: v.picklist(PLUGIN_LIFECYCLE_STATES),
  last_error: v.nullable(v.string()),
  updated_at: v.number(),
});

const CapabilitiesSchema = v.array(v.picklist(PLUGIN_CAPABILITIES));

function parseCaps(pluginId: string, json: string): readonly PluginCapability[] {
  try {
    const parsed = v.safeParse(CapabilitiesSchema, JSON.parse(json));
    if (parsed.success) return parsed.output;
    console.warn(`[plugin-store] ignoring invalid granted capabilities for '${pluginId}'`);
  } catch {
    console.warn(`[plugin-store] ignoring unparsable granted capabilities for '${pluginId}'`);
  }
  return [];
}

export function createSqlitePluginLifecycleStore(db: SqlDatabase): PluginLifecycleStore {
  return {
    load(pluginId) {
      const raw = db.prepare('SELECT * FROM plugins WHERE id = ?').get(pluginId);
      if (raw === undefined) return undefined;
      const parsed = v.safeParse(PluginRowSchema, raw);
      if (!parsed.success) {
        console.warn(`[plugin-store] skipping malformed row for '${pluginId}'`);
        return undefined;
      }
      const row = parsed.output;
      return {
        id: row.id,
        sourceType: row.source_type,
        sourcePath: row.source_path,
        version: row.version,
        enabled: row.enabled === 1,
        loadOrder: row.load_order,
        priorityOverride: row.priority_override,
        grantedCaps: parseCaps(row.id, row.granted_caps_json),
        status: row.status,
        lastError: row.last_error,
        updatedAt: row.updated_at,
      };
    },

    save(record) {
      db.prepare(
        `INSERT INTO plugins (
          id, source_type, source_path, version, enabled, load_order,
          priority_override, granted_caps_json, status, last_error, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          source_type = excluded.source_type,
          source_path = excluded.source_path,
          version = excluded.version,
          enabled = excluded.enabled,
          load_order = excluded.load_order,
          priority_override = excluded.priority_override,
          granted_caps_json = excluded.granted_caps_json,
          status = excluded.status,
          last_error = excluded.last_error,
          updated_at = excluded.updated_at`,
      ).run(
        record.id,
        record.sourceType,
        record.sourcePath,
        record.version,
        record.enabled ? 1 : 0,
        record.loadOrder,
        record.priorityOverride,
        JSON.stringify(record.grantedCaps),
        record.status,
        record.lastError,
        record.updatedAt,
      );
    },

    remove(pluginId) {
      // ON DELETE CASCADE clears settings/migrations/kv for this plugin.
      db.prepare('DELETE FROM plugins WHERE id = ?').run(pluginId);
    },
  };
}
