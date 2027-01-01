/**
 * `coord_delegations` aggregate queries.
 */

import * as v from 'valibot';
import {
  DELEGATION_STATES,
  type Delegation,
  type DelegationPatch,
  type DelegationStore,
} from '../delegation/types.ts';
import type { CoordStoreContext } from './context.ts';
import { asRow } from './rows.ts';

const nullableText = v.fallback(v.nullable(v.string()), null);
const nullableNumber = v.fallback(v.nullable(v.number()), null);

const DelegationRowSchema = v.object({
  id: v.fallback(v.string(), ''),
  source_session_id: v.fallback(v.string(), ''),
  target_session_id: v.fallback(v.string(), ''),
  client_request_id: v.fallback(v.string(), ''),
  brief: v.fallback(v.string(), ''),
  include_context: v.fallback(v.number(), 0),
  state: v.fallback(v.picklist(DELEGATION_STATES), 'failed'),
  turn_id: nullableText,
  turn_seq: nullableNumber,
  result_summary: nullableText,
  result_clipped: v.fallback(v.number(), 0),
  error: nullableText,
  consumed_at: nullableNumber,
  created_at: v.fallback(v.number(), 0),
  updated_at: v.fallback(v.number(), 0),
});

function parseDelegationRow(row: unknown): Delegation {
  const r = v.parse(DelegationRowSchema, asRow(row));
  return {
    id: r.id,
    sourceSessionId: r.source_session_id,
    targetSessionId: r.target_session_id,
    clientRequestId: r.client_request_id,
    brief: r.brief,
    includeContext: r.include_context === 1,
    state: r.state,
    turnId: r.turn_id,
    turnSeq: r.turn_seq,
    resultSummary: r.result_summary,
    resultTruncated: r.result_clipped === 1,
    error: r.error,
    consumedAt: r.consumed_at,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

const PATCH_COLUMNS: Readonly<Record<keyof DelegationPatch, string>> = {
  state: 'state',
  brief: 'brief',
  includeContext: 'include_context',
  createdAt: 'created_at',
  turnId: 'turn_id',
  turnSeq: 'turn_seq',
  resultSummary: 'result_summary',
  resultTruncated: 'result_clipped',
  error: 'error',
  consumedAt: 'consumed_at',
};

const sqlValue = (value: string | number | boolean | null): string | number | null =>
  typeof value === 'boolean' ? Number(value) : value;

export function createDelegationsStore(ctx: CoordStoreContext): DelegationStore {
  const { db } = ctx;

  const one = (where: string, value: string): Delegation | null => {
    const row = db.prepare(`SELECT * FROM coord_delegations WHERE ${where} = ?`).get(value);
    return row === undefined ? null : parseDelegationRow(row);
  };

  return {
    insertDelegation(row) {
      if (ctx.readonly) return;
      db.prepare(
        `INSERT INTO coord_delegations
          (id, source_session_id, target_session_id, client_request_id, brief, include_context, state,
           turn_id, turn_seq, result_summary, result_clipped, error, consumed_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        row.id,
        row.sourceSessionId,
        row.targetSessionId,
        row.clientRequestId,
        row.brief,
        Number(row.includeContext),
        row.state,
        row.turnId,
        row.turnSeq,
        row.resultSummary,
        Number(row.resultTruncated),
        row.error,
        row.consumedAt,
        row.createdAt,
        row.updatedAt,
      );
      ctx.ensureSidecarPerms();
    },
    getDelegation: (id) => one('id', id),
    getDelegationByRequest: (clientRequestId) => one('client_request_id', clientRequestId),
    listDelegations(filter = {}) {
      const where: string[] = [];
      const values: (string | number)[] = [];
      if (filter.sessionId !== undefined) {
        where.push('(source_session_id = ? OR target_session_id = ?)');
        values.push(filter.sessionId, filter.sessionId);
      }
      if (filter.sourceSessionId !== undefined) {
        where.push('source_session_id = ?');
        values.push(filter.sourceSessionId);
      }
      if (filter.targetSessionId !== undefined) {
        where.push('target_session_id = ?');
        values.push(filter.targetSessionId);
      }
      if (filter.states !== undefined) {
        where.push(`state IN (${filter.states.map(() => '?').join(', ')})`);
        values.push(...filter.states);
      }
      if (filter.unconsumed === true) where.push('consumed_at IS NULL');
      const clause = where.length > 0 ? ` WHERE ${where.join(' AND ')}` : '';
      // The newest `limit` rows, returned oldest first.
      const limit = filter.limit === undefined ? '' : ` LIMIT ${Math.max(1, Math.floor(filter.limit))}`;
      return db
        .prepare(`SELECT * FROM coord_delegations${clause} ORDER BY created_at DESC, rowid DESC${limit}`)
        .all(...values)
        .map(parseDelegationRow)
        .reverse();
    },
    updateDelegation(id, patch, updatedAt) {
      if (ctx.readonly) return;
      const entries = Object.entries(patch).filter(([, value]) => value !== undefined) as [
        keyof DelegationPatch,
        string | number | boolean | null,
      ][];
      const assignments = [...entries.map(([key]) => `${PATCH_COLUMNS[key]} = ?`), 'updated_at = ?'];
      db.prepare(`UPDATE coord_delegations SET ${assignments.join(', ')} WHERE id = ?`).run(
        ...entries.map(([, value]) => sqlValue(value)),
        updatedAt,
        id,
      );
      ctx.ensureSidecarPerms();
    },
  };
}
