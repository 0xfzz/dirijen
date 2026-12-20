/**
 * Coordination key/value state aggregate.
 */
import type { SqlDatabase } from '@dirijen/platform';
import type { ParticipantId } from '../types.ts';
import type { CoordStore } from './contracts.ts';
import { asRow, number, text } from './rows.ts';

export interface StateStoreDeps {
  readonly db: SqlDatabase;
  readonly readOnly: boolean;
  readonly transaction: <T>(fn: () => T) => T;
  readonly ensureSidecarPerms: () => void;
}

export function createStateStore(
  deps: StateStoreDeps,
): Pick<
  CoordStore,
  'getStateEntry' | 'putStateEntry' | 'listStateEntries' | 'countStateEntriesByRoot' | 'deleteStateEntry'
> {
  const { db, readOnly, transaction, ensureSidecarPerms } = deps;
  return {
    getStateEntry(rootId, key) {
      const row = db
        .prepare('SELECT * FROM coord_state WHERE root_id = ? AND key = ? LIMIT 1')
        .get(rootId, key);
      if (row === undefined) return null;
      const r = asRow(row);
      return {
        rootId: text(r['root_id']) as ParticipantId,
        key: text(r['key']),
        value: JSON.parse(text(r['value_json'])) as unknown,
        version: number(r['version']),
        updatedBy: text(r['updated_by']),
        updatedAt: number(r['updated_at']),
      };
    },

    putStateEntry(input) {
      return transaction(() => {
        const existing = db
          .prepare(
            'SELECT version, updated_by, updated_at, value_json FROM coord_state WHERE root_id = ? AND key = ? LIMIT 1',
          )
          .get(input.rootId, input.key);
        const existingVersion = existing !== undefined ? number(asRow(existing)['version']) : 0;

        if (input.expectedVersion !== undefined) {
          if (input.expectedVersion === 0 && existing !== undefined) {
            const cur = asRow(existing);
            return {
              status: 'conflict' as const,
              entry: {
                rootId: input.rootId,
                key: input.key,
                value: JSON.parse(text(cur['value_json'])) as unknown,
                version: existingVersion,
                updatedBy: text(cur['updated_by']),
                updatedAt: number(cur['updated_at']),
              },
            };
          }
          if (input.expectedVersion > 0 && existingVersion !== input.expectedVersion) {
            const cur = existing !== undefined ? asRow(existing) : undefined;
            return {
              status: 'conflict' as const,
              entry: {
                rootId: input.rootId,
                key: input.key,
                value: cur !== undefined ? (JSON.parse(text(cur['value_json'])) as unknown) : null,
                version: existingVersion,
                updatedBy: cur !== undefined ? text(cur['updated_by']) : '',
                updatedAt: cur !== undefined ? number(cur['updated_at']) : 0,
              },
            };
          }
        }

        const nextVersion = existingVersion + 1;
        if (!readOnly) {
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
      return rows.map((row) => {
        const r = asRow(row);
        return {
          rootId: text(r['root_id']) as ParticipantId,
          key: text(r['key']),
          value: JSON.parse(text(r['value_json'])) as unknown,
          version: number(r['version']),
          updatedBy: text(r['updated_by']),
          updatedAt: number(r['updated_at']),
        };
      });
    },

    countStateEntriesByRoot(rootId) {
      const row = asRow(db.prepare('SELECT COUNT(*) AS cnt FROM coord_state WHERE root_id = ?').get(rootId));
      return number(row['cnt']);
    },

    deleteStateEntry(rootId, key, expectedVersion) {
      return transaction(() => {
        const existing = db
          .prepare('SELECT version FROM coord_state WHERE root_id = ? AND key = ? LIMIT 1')
          .get(rootId, key);
        if (existing === undefined) {
          return expectedVersion !== undefined && expectedVersion > 0 ? 'conflict' : 'missing';
        }
        const version = number(asRow(existing)['version']);
        if (expectedVersion !== undefined && version !== expectedVersion) {
          return 'conflict';
        }
        if (!readOnly) {
          db.prepare('DELETE FROM coord_state WHERE root_id = ? AND key = ?').run(rootId, key);
        }
        return 'deleted';
      });
    },
  };
}
