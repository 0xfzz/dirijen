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

interface HarnessRow {
  id: string;
  enabled: number;
  priority: number;
  settings_json: string;
  package_spec: string | null;
  last_error: string | null;
  updated_at: number;
}

const SettingsSchema = v.record(v.string(), v.unknown());

function parseSettings(json: string): Record<string, unknown> {
  try {
    const parsed = v.safeParse(SettingsSchema, JSON.parse(json) as unknown);
    return parsed.success ? parsed.output : {};
  } catch {
    return {};
  }
}

function toRecord(row: HarnessRow): HarnessStateRecord {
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
      const row = db.prepare(`SELECT ${COLUMNS} FROM adapter_harnesses WHERE id = ?`).get(id) as
        | HarnessRow
        | undefined;
      return row ? toRecord(row) : undefined;
    },

    all() {
      const rows = db.prepare(`SELECT ${COLUMNS} FROM adapter_harnesses ORDER BY priority DESC, id`).all() as
        | HarnessRow[]
        | undefined;
      return (rows ?? []).map(toRecord);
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
