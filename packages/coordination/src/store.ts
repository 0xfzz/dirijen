/**
 * SQLite persistence for coordination primitives (`coord_*` tables).
 *
 * Sits on the `@dirijen/platform` `SqlDriver` port in WAL mode and owns only
 * its own prefixed tables in `<stateDir>/dirijen.db`, alongside `core_*`.
 */

import { dirname } from 'node:path';
import { createDefaultSqlDriver, openSqlDatabase, type SqlDatabase } from '@dirijen/platform';
import { existsSync, mkdirSync } from '@dirijen/platform/fs';
import type { CoordStore, CoordStoreOptions } from './store/contracts.ts';
import { COST_TIER_RANK } from './types.ts';

export type { LeaseRecord, QueuedBriefPayload } from './store/rows.ts';
export type { CoordStore, CoordStoreOptions };

const MAX_COORD_EVENTS = 10_000;
const EVENT_PRUNE_INTERVAL = 1000;

import {
  asRow,
  number,
  parseCatalogRow,
  parseEvent,
  parseLease,
  parseMessage,
  parseParticipant,
  parseRecord,
  parseRunRow,
  parseWorkspaceRow,
} from './store/rows.ts';
import { chmodDbBestEffort, runMigrations } from './store/schema.ts';
import { createStateStore } from './store/state.ts';

export function openCoordStore(opts: CoordStoreOptions): CoordStore {
  const ownsDb = opts.db === undefined;
  if (ownsDb) {
    if (!opts.path) throw new Error('openCoordStore requires either path or db');
    if (!opts.readonly) mkdirSync(dirname(opts.path), { recursive: true });
  }
  const db: SqlDatabase =
    opts.db ??
    openSqlDatabase(
      opts.path ?? ':memory:',
      opts.readonly ? { readonly: true } : undefined,
      opts.driver ?? createDefaultSqlDriver(),
    );
  const retainEvents = Math.max(1, Math.floor(opts.retainEvents ?? MAX_COORD_EVENTS));
  let eventWrites = 0;
  let walChmodDone = false;
  let txDepth = 0;
  let closed = false;

  if (!opts.readonly) {
    try {
      db.exec('PRAGMA journal_mode = WAL;');
    } catch {
      // Some in-memory or custom drivers ignore journal_mode.
    }
    try {
      db.exec('PRAGMA busy_timeout = 5000;');
    } catch {
      // Ignore if driver does not support busy_timeout.
    }
    runMigrations(db);
    if (ownsDb && opts.path && opts.path !== ':memory:') {
      chmodDbBestEffort(opts.path);
    }
  }

  const ensureSidecarPerms = (): void => {
    if (walChmodDone || !ownsDb || !opts.path || opts.path === ':memory:' || opts.readonly) return;
    if (existsSync(`${opts.path}-wal`) || existsSync(`${opts.path}-shm`)) {
      chmodDbBestEffort(opts.path);
      walChmodDone = true;
    }
  };

  const transaction = <T>(fn: () => T): T => {
    if (opts.readonly) return fn();
    if (txDepth > 0) {
      const sp = `coord_sp_${txDepth}`;
      txDepth += 1;
      db.exec(`SAVEPOINT ${sp};`);
      try {
        const result = fn();
        db.exec(`RELEASE SAVEPOINT ${sp};`);
        return result;
      } catch (error) {
        try {
          db.exec(`ROLLBACK TO SAVEPOINT ${sp};`);
          db.exec(`RELEASE SAVEPOINT ${sp};`);
        } catch {
          // Best effort savepoint rollback.
        }
        throw error;
      } finally {
        txDepth -= 1;
      }
    }
    txDepth += 1;
    db.exec('BEGIN IMMEDIATE;');
    try {
      const result = fn();
      db.exec('COMMIT;');
      ensureSidecarPerms();
      return result;
    } catch (error) {
      try {
        db.exec('ROLLBACK;');
      } catch {
        // Best effort rollback; the original error is more useful.
      }
      throw error;
    } finally {
      txDepth -= 1;
    }
  };

  const readSnapshot = <T>(fn: () => T): T => {
    if (txDepth > 0) return fn();
    txDepth += 1;
    let began = false;
    try {
      try {
        db.exec('BEGIN;');
        began = true;
      } catch {
        // Readonly or nested connections that refuse BEGIN run unwrapped once.
        return fn();
      }
      try {
        const result = fn();
        db.exec('COMMIT;');
        return result;
      } catch (error) {
        if (began) {
          try {
            db.exec('ROLLBACK;');
          } catch {
            // Ignore rollback failure on read snapshot.
          }
        }
        throw error;
      }
    } finally {
      txDepth -= 1;
    }
  };

  const stateStore = createStateStore({
    db,
    readOnly: opts.readonly === true,
    transaction,
    ensureSidecarPerms,
  });

  return {
    putRun(run) {
      if (opts.readonly) return;
      db.prepare(
        `INSERT INTO coord_runs
          (id, origin_session_id, cwd, kind, title, state, meta_json, deadline_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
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
      );
      ensureSidecarPerms();
    },

    getRun(id) {
      const row = db.prepare('SELECT * FROM coord_runs WHERE id = ?').get(id);
      return row === undefined ? null : parseRunRow(asRow(row));
    },

    getRunByOriginSessionId(originSessionId) {
      const row = db
        .prepare('SELECT * FROM coord_runs WHERE origin_session_id = ? ORDER BY created_at DESC LIMIT 1')
        .get(originSessionId);
      return row === undefined ? null : parseRunRow(asRow(row));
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
      return rows.map((row) => parseRunRow(asRow(row)));
    },

    putParticipant(participant, idempotencyKey) {
      if (opts.readonly) return;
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
      ensureSidecarPerms();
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
      if (opts.readonly) return;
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

    insertMessage(message, idempotencyKey) {
      if (opts.readonly) {
        return { ...message, seq: 0 };
      }
      const result = db
        .prepare(
          `INSERT INTO coord_messages
            (id, root_id, from_address, to_address, thread_id, reply_to_id, kind, status, body, options_json, answer, meta_json, idempotency_key, created_at, resolved_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          message.id,
          message.rootId ?? null,
          message.from,
          message.to,
          message.threadId ?? null,
          message.replyToId ?? null,
          message.kind,
          message.status,
          message.body,
          message.options !== undefined ? JSON.stringify(message.options) : null,
          message.answer ?? null,
          message.meta !== undefined ? JSON.stringify(message.meta) : null,
          idempotencyKey ?? null,
          message.createdAt,
          message.resolvedAt,
        );
      return { ...message, seq: Number(result.lastInsertRowid) };
    },

    getMessageByIdempotencyKey(rootId, idempotencyKey) {
      const row = db
        .prepare('SELECT * FROM coord_messages WHERE root_id = ? AND idempotency_key = ? LIMIT 1')
        .get(rootId, idempotencyKey);
      return row === undefined ? null : parseMessage(asRow(row));
    },

    getMessage(id) {
      const row = db.prepare('SELECT * FROM coord_messages WHERE id = ?').get(id);
      return row === undefined ? null : parseMessage(asRow(row));
    },

    listMessages(filter = {}) {
      const clauses: string[] = [];
      const params: unknown[] = [];
      if (filter.afterSeq !== undefined) {
        clauses.push('seq > ?');
        params.push(filter.afterSeq);
      }
      if (filter.rootId !== undefined) {
        clauses.push('root_id = ?');
        params.push(filter.rootId);
      }
      if (filter.to !== undefined) {
        clauses.push('to_address = ?');
        params.push(filter.to);
      }
      if (filter.from !== undefined) {
        clauses.push('from_address = ?');
        params.push(filter.from);
      }
      if (filter.status !== undefined && filter.status.length > 0) {
        clauses.push(`status IN (${filter.status.map(() => '?').join(', ')})`);
        params.push(...filter.status);
      }
      if (filter.kind !== undefined && filter.kind.length > 0) {
        clauses.push(`kind IN (${filter.kind.map(() => '?').join(', ')})`);
        params.push(...filter.kind);
      }
      if (filter.threadId !== undefined) {
        clauses.push('thread_id = ?');
        params.push(filter.threadId);
      }
      if (filter.replyToId !== undefined) {
        clauses.push('reply_to_id = ?');
        params.push(filter.replyToId);
      }
      const where = clauses.length > 0 ? ` WHERE ${clauses.join(' AND ')}` : '';
      const limit = filter.limit !== undefined ? ` LIMIT ${Math.max(1, Math.floor(filter.limit))}` : '';
      const rows = db
        .prepare(`SELECT * FROM coord_messages${where} ORDER BY seq ASC${limit}`)
        .all(...params) as unknown[];
      return rows.map((row) => parseMessage(asRow(row)));
    },

    countMessagesByRoot(rootId) {
      const row = asRow(
        db.prepare('SELECT COUNT(*) AS cnt FROM coord_messages WHERE root_id = ?').get(rootId),
      );
      return number(row['cnt']);
    },

    markMessagesDelivered(ids, recipient) {
      if (opts.readonly || ids.length === 0) return 0;
      const placeholders = ids.map(() => '?').join(', ');
      const result = db
        .prepare(
          `UPDATE coord_messages
           SET status = 'delivered'
           WHERE id IN (${placeholders})
             AND to_address = ?
             AND status = 'pending'
             AND kind NOT IN ('question', 'escalation')`,
        )
        .run(...ids, recipient);
      return Number(result.changes);
    },

    answerQuestion(messageId, answer, resolvedAt) {
      if (opts.readonly) return false;
      const result = db
        .prepare(
          `UPDATE coord_messages
           SET status = 'answered', answer = ?, resolved_at = ?
           WHERE id = ? AND kind IN ('question', 'escalation') AND status IN ('pending', 'delivered')`,
        )
        .run(answer, resolvedAt, messageId);
      return Number(result.changes) > 0;
    },

    expireQuestion(messageId, resolvedAt) {
      if (opts.readonly) return false;
      const result = db
        .prepare(
          `UPDATE coord_messages
           SET status = 'expired', resolved_at = ?
           WHERE id = ? AND kind IN ('question', 'escalation') AND status IN ('pending', 'delivered')`,
        )
        .run(resolvedAt, messageId);
      return Number(result.changes) > 0;
    },

    appendEvent(input) {
      if (opts.readonly) {
        return {
          seq: 0,
          type: input.type,
          ...(input.rootId !== undefined ? { rootId: input.rootId } : {}),
          ...(input.subjectId !== undefined ? { subjectId: input.subjectId } : {}),
          data: input.data,
          ts: input.ts,
        };
      }
      const result = db
        .prepare('INSERT INTO coord_events (type, root_id, subject_id, data_json, ts) VALUES (?, ?, ?, ?, ?)')
        .run(input.type, input.rootId ?? null, input.subjectId ?? null, JSON.stringify(input.data), input.ts);
      const seq = Number(result.lastInsertRowid);
      eventWrites += 1;
      if (eventWrites >= EVENT_PRUNE_INTERVAL || (seq > retainEvents && seq % EVENT_PRUNE_INTERVAL === 0)) {
        eventWrites = 0;
        db.prepare(
          `DELETE FROM coord_events WHERE seq IN (
             SELECT seq FROM coord_events ORDER BY seq DESC LIMIT -1 OFFSET ?
           )`,
        ).run(retainEvents);
      }
      ensureSidecarPerms();
      return {
        seq,
        type: input.type,
        ...(input.rootId !== undefined ? { rootId: input.rootId } : {}),
        ...(input.subjectId !== undefined ? { subjectId: input.subjectId } : {}),
        data: input.data,
        ts: input.ts,
      };
    },

    readEvents(input = {}) {
      return readSnapshot(() => {
        const afterSeq = Math.max(0, Math.floor(input.afterSeq ?? 0));
        const clauses = ['seq > ?'];
        const params: unknown[] = [afterSeq];
        if (input.beforeSeq !== undefined) {
          clauses.push('seq < ?');
          params.push(Math.max(1, Math.floor(input.beforeSeq)));
        }
        if (input.rootId !== undefined) {
          clauses.push('root_id = ?');
          params.push(input.rootId);
        }
        if (input.types !== undefined && input.types.length > 0) {
          clauses.push(`type IN (${input.types.map(() => '?').join(', ')})`);
          params.push(...input.types);
        }
        if (input.subjectId !== undefined) {
          clauses.push('subject_id = ?');
          params.push(input.subjectId);
        }
        const limitValue = input.limit !== undefined ? Math.max(1, Math.floor(input.limit)) : undefined;
        const readFromTail =
          (input.beforeSeq !== undefined || input.tail === true) && limitValue !== undefined;
        const where = clauses.join(' AND ');
        const rows = readFromTail
          ? (db
              .prepare(
                `SELECT * FROM (SELECT * FROM coord_events WHERE ${where} ORDER BY seq DESC LIMIT ${limitValue}) ORDER BY seq ASC`,
              )
              .all(...params) as unknown[])
          : (db
              .prepare(
                `SELECT * FROM coord_events WHERE ${where} ORDER BY seq ASC${limitValue !== undefined ? ` LIMIT ${limitValue}` : ''}`,
              )
              .all(...params) as unknown[]);
        const boundsRow = asRow(
          db
            .prepare(
              'SELECT COALESCE(MAX(seq), 0) AS head, COALESCE(MIN(seq), 0) AS minSeq FROM coord_events',
            )
            .get(),
        );
        const headSeq = number(boundsRow['head']);
        const minSeq = number(boundsRow['minSeq']);
        const firstSeq = rows[0] !== undefined ? number(asRow(rows[0])['seq']) : undefined;
        const hasOlderInFilter =
          readFromTail &&
          limitValue !== undefined &&
          rows.length === limitValue &&
          firstSeq !== undefined &&
          db
            .prepare(`SELECT 1 FROM coord_events WHERE ${where} AND seq < ? LIMIT 1`)
            .get(...params, firstSeq) !== undefined;
        const historyPrunedBeforeWindow =
          minSeq > 1 &&
          (readFromTail
            ? firstSeq !== undefined
              ? firstSeq <= minSeq
              : afterSeq < minSeq - 1
            : afterSeq < minSeq - 1);
        const truncated = hasOlderInFilter || historyPrunedBeforeWindow;
        return {
          headSeq,
          events: rows.map((row) => parseEvent(asRow(row))),
          truncated,
        };
      });
    },

    headSeq() {
      const row = asRow(db.prepare('SELECT COALESCE(MAX(seq), 0) AS head FROM coord_events').get());
      return number(row['head']);
    },

    putLease(lease) {
      if (opts.readonly) return;
      db.prepare(
        `INSERT INTO coord_leases
          (id, subject_id, kind, root_id, parent_id, depth, token_sha256, scopes_json, caps_json, issued_at, expires_at, revoked_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        lease.id,
        lease.subjectId,
        lease.kind,
        lease.rootId,
        lease.parentId,
        lease.depth,
        lease.tokenSha256,
        JSON.stringify({ scopes: lease.scopes }),
        JSON.stringify(lease.caps),
        lease.issuedAt,
        lease.expiresAt,
        lease.revokedAt,
      );
    },

    getLeaseByTokenHash(tokenSha256) {
      const row = db.prepare('SELECT * FROM coord_leases WHERE token_sha256 = ?').get(tokenSha256);
      return row === undefined ? null : parseLease(asRow(row));
    },

    getLatestLeaseBySubject(subjectId) {
      const row = db
        .prepare(
          'SELECT * FROM coord_leases WHERE subject_id = ? AND revoked_at IS NULL ORDER BY issued_at DESC LIMIT 1',
        )
        .get(subjectId);
      return row === undefined ? null : parseLease(asRow(row));
    },

    revokeLeasesBySubject(subjectId, revokedAt) {
      if (opts.readonly) return;
      db.prepare('UPDATE coord_leases SET revoked_at = ? WHERE subject_id = ? AND revoked_at IS NULL').run(
        revokedAt,
        subjectId,
      );
    },

    putWorkspace(lease) {
      if (opts.readonly) return;
      db.prepare(
        `INSERT INTO coord_workspaces
          (id, participant_id, root_cwd, worktree_path, branch, base_commit, seeded_skill_path, created_at, integrated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
          integrated_at = excluded.integrated_at`,
      ).run(
        lease.id,
        lease.participantId,
        lease.rootCwd,
        lease.worktreePath,
        lease.branch,
        lease.baseCommit,
        lease.seededSkillPath ?? null,
        lease.createdAt,
        lease.integratedAt,
      );
    },

    getWorkspaceByParticipant(participantId) {
      const row = db
        .prepare('SELECT * FROM coord_workspaces WHERE participant_id = ? ORDER BY created_at DESC LIMIT 1')
        .get(participantId);
      return row === undefined ? null : parseWorkspaceRow(asRow(row));
    },

    markWorkspaceIntegrated(id, integratedAt) {
      if (opts.readonly) return;
      db.prepare('UPDATE coord_workspaces SET integrated_at = ? WHERE id = ?').run(integratedAt, id);
    },

    putCatalogEntry(entry) {
      if (opts.readonly) return;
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
      if (opts.readonly) return false;
      const result = db.prepare('DELETE FROM coord_catalog WHERE id = ?').run(id);
      return Number(result.changes) > 0;
    },

    ...stateStore,

    transaction,

    close() {
      if (closed) return;
      closed = true;
      if (ownsDb) db.close();
    },
  };
}

export { leaseClaimsFromRecord, parseRecord } from './store/rows.ts';
