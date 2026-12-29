/**
 * `coord_messages` aggregate queries.
 */

import type { CoordStoreContext } from './context.ts';
import type { CoordStore } from './contracts.ts';
import { parseCountRow, parseMessage } from './rows.ts';

export type CoordMessagesStore = Pick<
  CoordStore,
  | 'insertMessage'
  | 'getMessageByIdempotencyKey'
  | 'getMessage'
  | 'listMessages'
  | 'countMessagesByRoot'
  | 'markMessagesDelivered'
  | 'answerQuestion'
  | 'expireQuestion'
  | 'setMessageDelivery'
  | 'listDeliveries'
  | 'markDeliveryDelivered'
  | 'resetSendingDeliveries'
>;

export function createMessagesStore(ctx: CoordStoreContext): CoordMessagesStore {
  const { db } = ctx;

  return {
    insertMessage(message, idempotencyKey) {
      if (ctx.readonly) {
        return { ...message, seq: 0 };
      }
      const result = db
        .prepare(
          `INSERT INTO coord_messages
            (id, root_id, from_address, to_address, thread_id, reply_to_id, kind, status, body, options_json, answer, meta_json, idempotency_key, created_at, resolved_at, delivery_state, delivery_attempts, next_attempt_at, delivered_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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
          message.deliveryState ?? null,
          message.deliveryAttempts ?? 0,
          message.nextAttemptAt ?? null,
          message.deliveredAt ?? null,
        );
      return { ...message, seq: Number(result.lastInsertRowid) };
    },

    getMessageByIdempotencyKey(rootId, idempotencyKey) {
      const row = db
        .prepare('SELECT * FROM coord_messages WHERE root_id = ? AND idempotency_key = ? LIMIT 1')
        .get(rootId, idempotencyKey);
      return row === undefined ? null : parseMessage(row);
    },

    getMessage(id) {
      const row = db.prepare('SELECT * FROM coord_messages WHERE id = ?').get(id);
      return row === undefined ? null : parseMessage(row);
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
      return rows.map((row) => parseMessage(row));
    },

    countMessagesByRoot(rootId) {
      return parseCountRow(
        db.prepare('SELECT COUNT(*) AS cnt FROM coord_messages WHERE root_id = ?').get(rootId),
      );
    },

    markMessagesDelivered(ids, recipient) {
      if (ctx.readonly || ids.length === 0) return 0;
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
      if (ctx.readonly) return false;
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
      if (ctx.readonly) return false;
      const result = db
        .prepare(
          `UPDATE coord_messages
           SET status = 'expired', resolved_at = ?
           WHERE id = ? AND kind IN ('question', 'escalation') AND status IN ('pending', 'delivered')`,
        )
        .run(resolvedAt, messageId);
      return Number(result.changes) > 0;
    },

    setMessageDelivery(id, patch) {
      if (ctx.readonly) return false;
      const result = db
        .prepare(
          `UPDATE coord_messages
           SET delivery_state = ?,
               delivery_attempts = COALESCE(?, delivery_attempts),
               next_attempt_at = CASE WHEN ? THEN ? ELSE next_attempt_at END,
               delivered_at = CASE WHEN ? THEN ? ELSE delivered_at END
           WHERE id = ?`,
        )
        .run(
          patch.state,
          patch.attempts ?? null,
          patch.nextAttemptAt !== undefined ? 1 : 0,
          patch.nextAttemptAt ?? null,
          patch.deliveredAt !== undefined ? 1 : 0,
          patch.deliveredAt ?? null,
          id,
        );
      return Number(result.changes) > 0;
    },

    listDeliveries(filter) {
      if (filter.states.length === 0) return [];
      const clauses = [`delivery_state IN (${filter.states.map(() => '?').join(', ')})`];
      const params: unknown[] = [...filter.states];
      if (filter.to !== undefined) {
        clauses.push('to_address = ?');
        params.push(filter.to);
      }
      if (filter.dueAt !== undefined) {
        clauses.push('(next_attempt_at IS NULL OR next_attempt_at <= ?)');
        params.push(filter.dueAt);
      }
      const limit = filter.limit !== undefined ? ` LIMIT ${Math.max(1, Math.floor(filter.limit))}` : '';
      const rows = db
        .prepare(`SELECT * FROM coord_messages WHERE ${clauses.join(' AND ')} ORDER BY seq ASC${limit}`)
        .all(...params) as unknown[];
      return rows.map((row) => parseMessage(row));
    },

    markDeliveryDelivered(ids, deliveredAt) {
      if (ctx.readonly || ids.length === 0) return 0;
      const result = db
        .prepare(
          `UPDATE coord_messages
           SET delivery_state = 'delivered', delivered_at = ?, next_attempt_at = NULL
           WHERE id IN (${ids.map(() => '?').join(', ')}) AND delivery_state IN ('pending', 'sending')`,
        )
        .run(deliveredAt, ...ids);
      return Number(result.changes);
    },

    resetSendingDeliveries() {
      if (ctx.readonly) return 0;
      const result = db
        .prepare(`UPDATE coord_messages SET delivery_state = 'pending' WHERE delivery_state = 'sending'`)
        .run();
      return Number(result.changes);
    },
  };
}
