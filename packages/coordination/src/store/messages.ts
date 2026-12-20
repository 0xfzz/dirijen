/**
 * `coord_messages` aggregate queries.
 */

import type { CoordStoreContext } from './context.ts';
import type { CoordStore } from './contracts.ts';
import { asRow, number, parseMessage } from './rows.ts';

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
  };
}
