/**
 * `coord_catalog` aggregate queries.
 */
import { COST_TIER_RANK } from '../types.ts';
import type { CoordStoreContext } from './context.ts';
import type { CoordStore } from './contracts.ts';
import { asRow, parseCatalogRow } from './rows.ts';

export type CoordCatalogStore = Pick<
  CoordStore,
  'putCatalogEntry' | 'getCatalogEntry' | 'listCatalogEntries' | 'deleteCatalogEntry'
>;

export function createCatalogStore(ctx: CoordStoreContext): CoordCatalogStore {
  const { db } = ctx;

  return {
    putCatalogEntry(entry) {
      if (ctx.readonly) return;
      db.prepare(
        `INSERT INTO coord_catalog
          (id, title, adapter_id, model, cost_tier, capabilities_json, good_for, avoid_for, effort, permission_mode, priority, enabled, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
          title = excluded.title,
          adapter_id = excluded.adapter_id,
          model = excluded.model,
          cost_tier = excluded.cost_tier,
          capabilities_json = excluded.capabilities_json,
          good_for = excluded.good_for,
          avoid_for = excluded.avoid_for,
          effort = excluded.effort,
          permission_mode = excluded.permission_mode,
          priority = excluded.priority,
          enabled = excluded.enabled,
          updated_at = excluded.updated_at`,
      ).run(
        entry.id,
        entry.title,
        entry.adapterId,
        entry.model,
        entry.costTier,
        JSON.stringify(entry.capabilities),
        entry.goodFor,
        entry.avoidFor ?? null,
        entry.effort ?? null,
        entry.permissionMode ?? null,
        entry.priority,
        entry.enabled ? 1 : 0,
        entry.updatedAt,
      );
    },

    getCatalogEntry(id) {
      const row = db.prepare('SELECT * FROM coord_catalog WHERE id = ?').get(id);
      return row === undefined ? null : parseCatalogRow(asRow(row));
    },

    listCatalogEntries() {
      const rows = db.prepare('SELECT * FROM coord_catalog').all() as unknown[];
      return rows
        .map((row) => parseCatalogRow(asRow(row)))
        .sort((a, b) => {
          const costDiff = COST_TIER_RANK[a.costTier] - COST_TIER_RANK[b.costTier];
          if (costDiff !== 0) return costDiff;
          if (b.priority !== a.priority) return b.priority - a.priority;
          return a.id.localeCompare(b.id);
        });
    },

    deleteCatalogEntry(id) {
      if (ctx.readonly) return false;
      const result = db.prepare('DELETE FROM coord_catalog WHERE id = ?').run(id);
      return Number(result.changes) > 0;
    },
  };
}
