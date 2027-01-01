/**
 * `coord_runs` aggregate queries.
 */

import type { CoordStoreContext } from './context.ts';
import type { CoordStore } from './contracts.ts';
import { parseRunRow } from './rows.ts';

export type CoordRunsStore = Pick<
  CoordStore,
  'putRun' | 'getRun' | 'getRunByOriginSessionId' | 'listRunsByOriginSessionId' | 'listRuns'
>;

export function createRunsStore(ctx: CoordStoreContext): CoordRunsStore {
  const { db } = ctx;

  return {
    putRun(run) {
      if (ctx.readonly) return;
      db.prepare(
        `INSERT INTO coord_runs
          (id, origin_session_id, cwd, kind, title, state, meta_json, deadline_at, created_at, updated_at,
           creator_session_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
          origin_session_id = excluded.origin_session_id,
          cwd = excluded.cwd,
          kind = excluded.kind,
          title = excluded.title,
          state = excluded.state,
          meta_json = excluded.meta_json,
          deadline_at = excluded.deadline_at,
          updated_at = excluded.updated_at`,
      ).run(
        run.id,
        run.originSessionId,
        run.cwd,
        run.kind ?? null,
        run.title ?? null,
        run.state,
        run.meta !== undefined ? JSON.stringify(run.meta) : null,
        run.deadlineAt,
        run.createdAt,
        run.updatedAt,
        run.creatorSessionId ?? null,
      );
      ctx.ensureSidecarPerms();
    },

    getRun(id) {
      const row = db.prepare('SELECT * FROM coord_runs WHERE id = ?').get(id);
      return row === undefined ? null : parseRunRow(row);
    },

    getRunByOriginSessionId(originSessionId) {
      const row = db
        .prepare('SELECT * FROM coord_runs WHERE origin_session_id = ? ORDER BY created_at DESC LIMIT 1')
        .get(originSessionId);
      return row === undefined ? null : parseRunRow(row);
    },

    listRunsByOriginSessionId(originSessionId) {
      const rows = db
        .prepare('SELECT * FROM coord_runs WHERE origin_session_id = ? ORDER BY created_at DESC, id DESC')
        .all(originSessionId) as unknown[];
      return rows.map((row) => parseRunRow(row));
    },

    listRuns(filter = {}) {
      const clauses: string[] = [];
      const params: unknown[] = [];
      if (filter.cwd !== undefined) {
        clauses.push('cwd = ?');
        params.push(filter.cwd);
      }
      if (filter.kind !== undefined) {
        clauses.push('kind = ?');
        params.push(filter.kind);
      }
      if (filter.state !== undefined) {
        clauses.push('state = ?');
        params.push(filter.state);
      }
      const where = clauses.length > 0 ? ` WHERE ${clauses.join(' AND ')}` : '';
      const limit = filter.limit !== undefined ? ` LIMIT ${Math.max(1, Math.floor(filter.limit))}` : '';
      const rows = db
        .prepare(`SELECT * FROM coord_runs${where} ORDER BY created_at DESC, id DESC${limit}`)
        .all(...params) as unknown[];
      return rows.map((row) => parseRunRow(row));
    },
  };
}
