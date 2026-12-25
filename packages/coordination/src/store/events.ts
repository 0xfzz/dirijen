/**
 * `coord_events` append/read queries with bounded retention.
 */

import type { CoordStoreContext } from './context.ts';
import type { CoordStore } from './contracts.ts';
import { parseEvent, parseEventBounds, parseHeadSeqRow } from './rows.ts';

export const DEFAULT_EVENT_PRUNE_INTERVAL = 1000;

export type CoordEventsStore = Pick<CoordStore, 'appendEvent' | 'readEvents' | 'headSeq'>;

export function createEventsStore(
  ctx: CoordStoreContext,
  retainEvents: number,
  eventPruneInterval: number = DEFAULT_EVENT_PRUNE_INTERVAL,
): CoordEventsStore {
  const { db } = ctx;
  const pruneInterval = Math.max(1, Math.floor(eventPruneInterval));
  let eventWrites = 0;

  return {
    appendEvent(input) {
      if (ctx.readonly) {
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
      if (eventWrites >= pruneInterval || (seq > retainEvents && seq % pruneInterval === 0)) {
        eventWrites = 0;
        db.prepare(
          `DELETE FROM coord_events WHERE seq IN (
             SELECT seq FROM coord_events ORDER BY seq DESC LIMIT -1 OFFSET ?
           )`,
        ).run(retainEvents);
      }
      ctx.ensureSidecarPerms();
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
      return ctx.readSnapshot(() => {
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
        const events = rows.map((row) => parseEvent(row));
        const bounds = parseEventBounds(
          db
            .prepare(
              'SELECT COALESCE(MAX(seq), 0) AS head, COALESCE(MIN(seq), 0) AS minSeq FROM coord_events',
            )
            .get(),
        );
        const headSeq = bounds.headSeq;
        const minSeq = bounds.minSeq;
        const firstSeq = events[0]?.seq;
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
          events,
          truncated,
        };
      });
    },

    headSeq() {
      return parseHeadSeqRow(db.prepare('SELECT COALESCE(MAX(seq), 0) AS head FROM coord_events').get());
    },
  };
}
