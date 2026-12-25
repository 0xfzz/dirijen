/**
 * SQLite-backed `HarnessLifecycleStore` for the `adapter_harnesses` table.
 *
 * One row per adapter id holding the host's decisions about that harness —
 * enabled, priority, the settings the operator collected, and the last load
 * error — so a BYO harness keeps its configuration across restarts without the
 * adapter package ever writing to a database.
 */

import type { SqlDatabase } from '@dirijen/web-sdk/server';
import * as v from 'valibot';
import { decodeJsonRow, decodeRow } from '../state/row-decode.ts';

export interface HarnessStateRecord {
  readonly id: string;
  readonly enabled: boolean;
  readonly priority: number;
  readonly settings: Record<string, unknown>;
  /** The npm/workspace specifier a package install was recorded from, when any. */
  readonly packageSpec: string | null;
  readonly lastError: string | null;
  readonly updatedAt: number;
}

/** The narrow port the manager writes through; SQLite is one adapter. */
export interface HarnessLifecycleStore {
  load(id: string): HarnessStateRecord | undefined;
  all(): HarnessStateRecord[];
  save(record: HarnessStateRecord): void;
  remove(id: string): void;
}

const HarnessRowSchema = v.object({
  id: v.string(),
  enabled: v.picklist([0, 1]),
  priority: v.number(),
  settings_json: v.string(),
  package_spec: v.nullable(v.string()),
  last_error: v.nullable(v.string()),
  updated_at: v.number(),
});

const SettingsSchema = v.record(v.string(), v.unknown());

function parseSettings(json: string): Record<string, unknown> {
  const parsed = decodeJsonRow(SettingsSchema, json);
  return parsed.ok ? parsed.value : {};
}

function toRecord(row: v.InferOutput<typeof HarnessRowSchema>): HarnessStateRecord {
  return {
    id: row.id,
    enabled: row.enabled === 1,
    priority: row.priority,
    settings: parseSettings(row.settings_json),
    packageSpec: row.package_spec,
    lastError: row.last_error,
    updatedAt: row.updated_at,
  };
}

const COLUMNS = 'id, enabled, priority, settings_json, package_spec, last_error, updated_at';

export function createSqliteHarnessStore(db: SqlDatabase): HarnessLifecycleStore {
  return {
    load(id) {
      const raw = db.prepare(`SELECT ${COLUMNS} FROM adapter_harnesses WHERE id = ?`).get(id);
      if (raw === undefined) return undefined;
      const decoded = decodeRow(HarnessRowSchema, raw);
      if (!decoded.ok) {
        console.warn(`[harness-store] skipping malformed row for '${id}': ${decoded.error}`);
        return undefined;
      }
      return toRecord(decoded.value);
    },

    all() {
      const rows = db.prepare(`SELECT ${COLUMNS} FROM adapter_harnesses ORDER BY priority DESC, id`).all();
      const out: HarnessStateRecord[] = [];
      for (const raw of rows) {
        const decoded = decodeRow(HarnessRowSchema, raw);
        if (!decoded.ok) {
          console.warn(`[harness-store] skipping malformed adapter_harnesses row: ${decoded.error}`);
          continue;
        }
        out.push(toRecord(decoded.value));
      }
      return out;
    },

    save(record) {
      db.prepare(
        `INSERT INTO adapter_harnesses (
          id, enabled, priority, settings_json, package_spec, last_error, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          enabled = excluded.enabled,
          priority = excluded.priority,
          settings_json = excluded.settings_json,
          package_spec = excluded.package_spec,
          last_error = excluded.last_error,
          updated_at = excluded.updated_at`,
      ).run(
        record.id,
        record.enabled ? 1 : 0,
        record.priority,
        JSON.stringify(record.settings),
        record.packageSpec,
        record.lastError,
        record.updatedAt,
      );
    },

    remove(id) {
      db.prepare('DELETE FROM adapter_harnesses WHERE id = ?').run(id);
    },
  };
}
