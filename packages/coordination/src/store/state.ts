/**
 * Coordination key/value state aggregate.
 */

import type { CoordStoreContext } from './context.ts';
import type { CoordStore } from './contracts.ts';
import { parseCountRow, parseStateRow, parseStateVersionRow } from './rows.ts';

export function createStateStore(
  ctx: CoordStoreContext,
): Pick<
  CoordStore,
  'getStateEntry' | 'putStateEntry' | 'listStateEntries' | 'countStateEntriesByRoot' | 'deleteStateEntry'
> {
  const { db, readonly, transaction, ensureSidecarPerms } = ctx;
  return {
    getStateEntry(rootId, key) {
      const row = db
        .prepare('SELECT * FROM coord_state WHERE root_id = ? AND key = ? LIMIT 1')
        .get(rootId, key);
      return row === undefined ? null : parseStateRow(row);
    },

    putStateEntry(input) {
      return transaction(() => {
        const existing = db
          .prepare('SELECT * FROM coord_state WHERE root_id = ? AND key = ? LIMIT 1')
          .get(input.rootId, input.key);
        const existingEntry = existing !== undefined ? parseStateRow(existing) : null;
        const existingVersion = existingEntry?.version ?? 0;

        if (input.expectedVersion !== undefined) {
          if (input.expectedVersion === 0 && existingEntry !== null) {
            return { status: 'conflict' as const, entry: existingEntry };
          }
          if (input.expectedVersion > 0 && existingVersion !== input.expectedVersion) {
            return {
              status: 'conflict' as const,
              entry: existingEntry ?? {
                rootId: input.rootId,
                key: input.key,
                value: null,
                version: 0,
                updatedBy: '',
                updatedAt: 0,
              },
            };
          }
        }

        const nextVersion = existingVersion + 1;
        if (!readonly) {
          db.prepare(
            `INSERT INTO coord_state (root_id, key, value_json, version, updated_by, updated_at)
             VALUES (?, ?, ?, ?, ?, ?)
             ON CONFLICT(root_id, key) DO UPDATE SET
              value_json = excluded.value_json,
              version = excluded.version,
              updated_by = excluded.updated_by,
              updated_at = excluded.updated_at`,
          ).run(input.rootId, input.key, input.valueJson, nextVersion, input.updatedBy, input.updatedAt);
          ensureSidecarPerms();
        }
        return {
          status: 'ok' as const,
          entry: {
            rootId: input.rootId,
            key: input.key,
            value: input.value,
            version: nextVersion,
            updatedBy: input.updatedBy,
            updatedAt: input.updatedAt,
          },
        };
      });
    },

    listStateEntries(rootId, listOpts = {}) {
      const clauses = ['root_id = ?'];
      const params: unknown[] = [rootId];
      if (listOpts.prefix !== undefined && listOpts.prefix !== '') {
        clauses.push('key LIKE ? ESCAPE ?');
        const escaped = listOpts.prefix.replace(/[\\%_]/g, (m) => `\\${m}`);
        params.push(`${escaped}%`, '\\');
      }
      const limit = listOpts.limit !== undefined ? ` LIMIT ${Math.max(1, Math.floor(listOpts.limit))}` : '';
      const rows = db
        .prepare(`SELECT * FROM coord_state WHERE ${clauses.join(' AND ')} ORDER BY key ASC${limit}`)
        .all(...params) as unknown[];
      return rows.map((row) => parseStateRow(row));
    },

    countStateEntriesByRoot(rootId) {
      return parseCountRow(
        db.prepare('SELECT COUNT(*) AS cnt FROM coord_state WHERE root_id = ?').get(rootId),
      );
    },

    deleteStateEntry(rootId, key, expectedVersion) {
      return transaction(() => {
        const existing = db
          .prepare('SELECT version FROM coord_state WHERE root_id = ? AND key = ? LIMIT 1')
          .get(rootId, key);
        if (existing === undefined) {
          return expectedVersion !== undefined && expectedVersion > 0 ? 'conflict' : 'missing';
        }
        const version = parseStateVersionRow(existing);
        if (expectedVersion !== undefined && version !== expectedVersion) {
          return 'conflict';
        }
        if (!readonly) {
          db.prepare('DELETE FROM coord_state WHERE root_id = ? AND key = ?').run(rootId, key);
        }
        return 'deleted';
      });
    },
  };
}
