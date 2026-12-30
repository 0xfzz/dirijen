/**
 * `coord_budgets` and `coord_usage_cursors` rows. The budget module owns the
 * JSON shapes; this only stores them.
 */
import type { CoordStoreContext } from './context.ts';
import type { CoordStore } from './contracts.ts';
import { asRow } from './rows.ts';

export type CoordBudgetStore = Pick<
  CoordStore,
  'getBudgetRecord' | 'putBudgetRecord' | 'getUsageCursor' | 'putUsageCursor'
>;

export function createBudgetStore(ctx: CoordStoreContext): CoordBudgetStore {
  const { db } = ctx;
  const read = (table: string, keyColumn: string, key: string): string | null => {
    const row = db.prepare(`SELECT data_json FROM ${table} WHERE ${keyColumn} = ?`).get(key);
    const data = row === undefined ? undefined : asRow(row)['data_json'];
    return typeof data === 'string' ? data : null;
  };
  const write = (table: string, keyColumn: string, key: string, data: string): void => {
    if (ctx.readonly) return;
    db.prepare(
      `INSERT INTO ${table} (${keyColumn}, data_json) VALUES (?, ?)
       ON CONFLICT(${keyColumn}) DO UPDATE SET data_json = excluded.data_json`,
    ).run(key, data);
    ctx.ensureSidecarPerms();
  };
  return {
    getBudgetRecord: (rootId) => read('coord_budgets', 'root_id', rootId),
    putBudgetRecord: (rootId, data) => write('coord_budgets', 'root_id', rootId, data),
    getUsageCursor: (sessionId) => read('coord_usage_cursors', 'session_id', sessionId),
    putUsageCursor: (sessionId, data) => write('coord_usage_cursors', 'session_id', sessionId, data),
  };
}
