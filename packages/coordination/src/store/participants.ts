/**
 * `coord_participants` aggregate queries.
 */

import type { CoordStoreContext } from './context.ts';
import type { CoordStore } from './contracts.ts';
import { asRow, number, parseParticipant, parseRecord } from './rows.ts';

export type CoordParticipantsStore = Pick<
  CoordStore,
  | 'putParticipant'
  | 'getParticipantByIdempotencyKey'
  | 'sumTurnsByRoot'
  | 'setQueuedBrief'
  | 'getQueuedBrief'
  | 'getParticipant'
  | 'getParticipantByAddress'
  | 'getParticipantBySessionId'
  | 'getParticipantByName'
  | 'listParticipants'
  | 'countParticipantsByRoot'
  | 'findCoordinator'
  | 'findCoordinatorByCwd'
>;

export function createParticipantsStore(ctx: CoordStoreContext): CoordParticipantsStore {
  const { db } = ctx;

  return {
    putParticipant(participant, idempotencyKey) {
      if (ctx.readonly) return;
      db.prepare(
        `INSERT INTO coord_participants
          (id, address, root_id, parent_id, session_id, role, name, profile_id, adapter_id, model, cost_tier, cwd, depth, state, data_json, idempotency_key, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
          address = excluded.address,
          root_id = excluded.root_id,
          parent_id = excluded.parent_id,
          session_id = excluded.session_id,
          role = excluded.role,
          name = excluded.name,
          profile_id = excluded.profile_id,
          adapter_id = excluded.adapter_id,
          model = excluded.model,
          cost_tier = excluded.cost_tier,
          cwd = excluded.cwd,
          depth = excluded.depth,
          state = excluded.state,
          data_json = excluded.data_json,
          idempotency_key = COALESCE(coord_participants.idempotency_key, excluded.idempotency_key),
          updated_at = excluded.updated_at`,
      ).run(
        participant.id,
        participant.address,
        participant.rootId,
        participant.parentId,
        participant.sessionId,
        participant.role,
        participant.name ?? null,
        participant.profileId ?? null,
        participant.adapterId,
        participant.model ?? null,
        participant.costTier ?? null,
        participant.cwd,
        participant.depth,
        participant.state,
        JSON.stringify({
          turnCount: participant.turnCount ?? 0,
          ...(participant.caps !== undefined ? { caps: participant.caps } : {}),
          ...(participant.effort !== undefined ? { effort: participant.effort } : {}),
          ...(participant.autoSettle !== undefined ? { autoSettle: participant.autoSettle } : {}),
          ...(participant.wakeParentOnEvent !== undefined
            ? { wakeParentOnEvent: participant.wakeParentOnEvent }
            : {}),
          ...(participant.workspace !== undefined ? { workspace: participant.workspace } : {}),
          ...(participant.report !== undefined ? { report: participant.report } : {}),
          ...(participant.reportSource !== undefined ? { reportSource: participant.reportSource } : {}),
          ...(participant.error !== undefined ? { error: participant.error } : {}),
          ...(participant.dependsOn !== undefined ? { dependsOn: participant.dependsOn } : {}),
          ...(participant.onDepFailure !== undefined ? { onDepFailure: participant.onDepFailure } : {}),
          ...(participant.inspectParticipantIds !== undefined
            ? { inspectParticipantIds: participant.inspectParticipantIds }
            : {}),
          ...(participant.meta !== undefined ? { meta: participant.meta } : {}),
        }),
        idempotencyKey ?? null,
        participant.createdAt,
        participant.updatedAt,
      );
      if (participant.state !== 'queued') {
        db.prepare(
          'UPDATE coord_participants SET queued_brief_json = NULL WHERE id = ? AND queued_brief_json IS NOT NULL',
        ).run(participant.id);
      }
      ctx.ensureSidecarPerms();
    },

    getParticipantByIdempotencyKey(rootId, idempotencyKey) {
      const row = db
        .prepare('SELECT * FROM coord_participants WHERE root_id = ? AND idempotency_key = ? LIMIT 1')
        .get(rootId, idempotencyKey);
      return row === undefined ? null : parseParticipant(asRow(row));
    },

    sumTurnsByRoot(rootId) {
      const row = asRow(
        db
          .prepare(
            "SELECT COALESCE(SUM(json_extract(data_json, '$.turnCount')), 0) AS total FROM coord_participants WHERE root_id = ?",
          )
          .get(rootId),
      );
      return number(row['total']);
    },

    setQueuedBrief(participantId, payload) {
      if (ctx.readonly) return;
      db.prepare('UPDATE coord_participants SET queued_brief_json = ? WHERE id = ?').run(
        payload === null ? null : JSON.stringify(payload),
        participantId,
      );
    },

    getQueuedBrief(participantId) {
      const row = db
        .prepare('SELECT queued_brief_json FROM coord_participants WHERE id = ?')
        .get(participantId);
      if (row === undefined) return null;
      const raw = asRow(row)['queued_brief_json'];
      if (typeof raw !== 'string' || raw === '') return null;
      const parsed = parseRecord(raw);
      const brief = parsed['brief'];
      const timeoutMs = parsed['timeoutMs'];
      if (typeof brief !== 'string' || typeof timeoutMs !== 'number' || !Number.isFinite(timeoutMs)) {
        return null;
      }
      return { brief, timeoutMs };
    },

    getParticipant(id) {
      const row = db.prepare('SELECT * FROM coord_participants WHERE id = ?').get(id);
      return row === undefined ? null : parseParticipant(asRow(row));
    },

    getParticipantByAddress(address) {
      const row = db.prepare('SELECT * FROM coord_participants WHERE address = ?').get(address);
      return row === undefined ? null : parseParticipant(asRow(row));
    },

    getParticipantBySessionId(sessionId) {
      const row = db
        .prepare('SELECT * FROM coord_participants WHERE session_id = ? ORDER BY created_at DESC LIMIT 1')
        .get(sessionId);
      return row === undefined ? null : parseParticipant(asRow(row));
    },

    getParticipantByName(rootId, name) {
      const row = db
        .prepare('SELECT * FROM coord_participants WHERE root_id = ? AND name = ? LIMIT 1')
        .get(rootId, name);
      return row === undefined ? null : parseParticipant(asRow(row));
    },

    listParticipants(filter = {}) {
      const clauses: string[] = [];
      const params: unknown[] = [];
      if (filter.rootId !== undefined) {
        clauses.push('root_id = ?');
        params.push(filter.rootId);
      }
      if (filter.parentId !== undefined) {
        if (filter.parentId === null) {
          clauses.push('parent_id IS NULL');
        } else {
          clauses.push('parent_id = ?');
          params.push(filter.parentId);
        }
      }
      if (filter.role !== undefined) {
        clauses.push('role = ?');
        params.push(filter.role);
      }
      if (filter.state !== undefined) {
        clauses.push('state = ?');
        params.push(filter.state);
      }
      const where = clauses.length > 0 ? ` WHERE ${clauses.join(' AND ')}` : '';
      const rows = db
        .prepare(`SELECT * FROM coord_participants${where} ORDER BY created_at ASC, id ASC`)
        .all(...params) as unknown[];
      return rows.map((row) => parseParticipant(asRow(row)));
    },

    countParticipantsByRoot(rootId) {
      const row = asRow(
        db.prepare('SELECT COUNT(*) AS cnt FROM coord_participants WHERE root_id = ?').get(rootId),
      );
      return number(row['cnt']);
    },

    findCoordinator() {
      const row = db
        .prepare(
          `SELECT * FROM coord_participants
           WHERE role = 'coordinator' AND parent_id IS NULL AND session_id IS NULL
           ORDER BY created_at ASC LIMIT 1`,
        )
        .get();
      return row === undefined ? null : parseParticipant(asRow(row));
    },

    findCoordinatorByCwd(cwd) {
      const row = db
        .prepare(
          `SELECT * FROM coord_participants
           WHERE role = 'coordinator' AND parent_id IS NULL AND session_id IS NULL AND cwd = ?
           ORDER BY created_at ASC LIMIT 1`,
        )
        .get(cwd);
      return row === undefined ? null : parseParticipant(asRow(row));
    },
  };
}
