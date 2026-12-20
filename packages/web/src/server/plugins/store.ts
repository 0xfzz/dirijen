/**
 * SQLite-backed `PluginLifecycleStore` for the `plugins` table (PRD §8.1).
 *
 * One row per plugin id holding the persisted lifecycle picture: source,
 * version, enable flag, load order, priority override, granted capabilities,
 * current status, and the last error. The lifecycle manager is the only writer;
 * `/api/plugins/*` reads through it.
 */

import type { PluginCapability } from '@dirijen/web-sdk';
import type { PluginLifecycleStore, PluginStateRecord, SqlDatabase } from '@dirijen/web-sdk/server';
import * as v from 'valibot';

interface PluginRow {
  id: string;
  source_type: string;
  source_path: string;
  version: string;
  enabled: number;
  load_order: number;
  priority_override: number | null;
  granted_caps_json: string;
  status: string;
  last_error: string | null;
  updated_at: number;
}

const CapsSchema = v.array(v.unknown());

function parseCaps(json: string): PluginCapability[] {
  try {
    const parsed = v.safeParse(CapsSchema, JSON.parse(json) as unknown);
    return parsed.success
      ? (parsed.output.filter((item): item is string => typeof item === 'string') as PluginCapability[])
      : [];
  } catch {
    return [];
  }
}

export function createSqlitePluginLifecycleStore(db: SqlDatabase): PluginLifecycleStore {
  return {
    load(pluginId) {
      const row = db.prepare('SELECT * FROM plugins WHERE id = ?').get(pluginId) as PluginRow | undefined;
      if (!row) return undefined;
      return {
        id: row.id,
        sourceType: row.source_type,
        sourcePath: row.source_path,
        version: row.version,
        enabled: row.enabled === 1,
        loadOrder: row.load_order,
        priorityOverride: row.priority_override,
        grantedCaps: parseCaps(row.granted_caps_json),
        status: row.status as PluginStateRecord['status'],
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
