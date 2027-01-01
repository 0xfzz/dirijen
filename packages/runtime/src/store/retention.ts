/**
 * Durable event retention, applied per session so a busy one can never evict
 * another's history. Each pass compacts streamed deltas first, then drops the
 * session's oldest events beyond `retain`. Deleting a session leaves its history
 * in the log, so all deleted sessions share one more `retain` budget.
 */
import type { AdapterCtx, StreamItem } from '@dirijen/protocol';
import { RUNTIME_DEFAULTS } from '../defaults.ts';
import { compactDeltaRuns } from './delta-compaction.ts';
import { decodeStreamItemRows } from './rows.ts';
import type { SharedValues } from './shared-values.ts';
import type { StoreDatabase } from './statements.ts';

const COMPACTED_THROUGH_KEY = 'events_compacted_through';

export interface EventRetentionDeps {
  readonly ctx: Pick<AdapterCtx, 'log'>;
  readonly database: StoreDatabase;
  readonly shared: SharedValues;
  /** Newest events kept per session (runtime-global events form their own group). */
  readonly retain: number;
}

export interface EventRetention {
  /** Note an appended event; runs a pass when its turn ends or enough piled up. */
  recordAppend(item: StreamItem): void;
  /** Run a pass for every session appended to since its last one. */
  flush(): void;
  /** Trim every stored session, for a log written under a different `retain`. */
  trimAll(): void;
  /** Highest `seq` ever folded into an earlier event; 0 when nothing was compacted. */
  compactedThrough(): number;
}

export function createEventRetention(deps: EventRetentionDeps): EventRetention {
  const { ctx, database, retain, shared } = deps;
  const interval = Math.max(RUNTIME_DEFAULTS.store.pruneMinInterval, Math.floor(retain / 2));
  /** Appends per session since its last pass. */
  const pending = new Map<string | null, number>();
  /** Per session, the `seq` after which the next pass starts. */
  const compactedUpTo = new Map<string | null, number>();

  const compactedThrough = (): number => {
    const row = database.statements.metaGet?.get(COMPACTED_THROUGH_KEY) as { value?: string } | undefined;
    return Number(row?.value ?? 0) || 0;
  };

  const trim = (sessionId: string | null): void => {
    database.statements.trimSessionEvents?.run(sessionId, sessionId, retain);
  };

  const trimDeleted = (): void => {
    database.statements.trimDeletedSessionEvents?.run(retain);
  };

  const compact = (sessionId: string | null): void => {
    const { sessionEventsAfter, updateEvent, deleteEvent, metaSet } = database.statements;
    if (!sessionEventsAfter || !updateEvent || !deleteEvent || !metaSet) return;
    const rows = (
      sessionEventsAfter.all(sessionId, compactedUpTo.get(sessionId) ?? 0) as Array<{ data_json: string }>
    ).map((row) => ({ data_json: shared.expand(row.data_json) }));
    const items = decodeStreamItemRows(rows, (msg) => ctx.log.warn({ msg }));
    let through = compactedThrough();
    const absorbed = new Set<number>();
    for (const run of compactDeltaRuns(items, RUNTIME_DEFAULTS.store.deltaMaxChars)) {
      updateEvent.run(shared.itemJson(run.item), run.item.seq);
      for (const seq of run.absorbed) {
        deleteEvent.run(seq);
        absorbed.add(seq);
      }
      through = Math.max(through, run.absorbed.at(-1) ?? 0);
    }
    if (through > 0) metaSet.run(COMPACTED_THROUGH_KEY, String(through));
    // Look at the last surviving event again next time: its run may continue.
    const tail = items.findLast((item) => !absorbed.has(item.seq));
    if (tail !== undefined) compactedUpTo.set(sessionId, tail.seq - 1);
  };

  /** One atomic pass. Retention is housekeeping: a failure is logged, never thrown into a turn. */
  const pass = (sessionId: string | null): void => {
    const { db } = database;
    if (!db) return;
    pending.delete(sessionId);
    const watermark = compactedUpTo.get(sessionId);
    try {
      db.exec('BEGIN IMMEDIATE;');
      try {
        compact(sessionId);
        trim(sessionId);
        db.exec('COMMIT;');
      } catch (error) {
        db.exec('ROLLBACK;');
        throw error;
      }
    } catch (error) {
      if (watermark === undefined) compactedUpTo.delete(sessionId);
      else compactedUpTo.set(sessionId, watermark);
      ctx.log.warn({ msg: 'event retention pass failed', sessionId, error: String(error) });
    }
  };

  return {
    recordAppend(item) {
      const sessionId = item.sessionId ?? null;
      const count = (pending.get(sessionId) ?? 0) + 1;
      pending.set(sessionId, count);
      if (count >= interval || item.event.type === 'turn.completed') pass(sessionId);
      if (item.event.type === 'session.deleted') trimDeleted();
    },
    flush() {
      for (const sessionId of [...pending.keys()]) pass(sessionId);
    },
    trimAll() {
      const rows = (database.statements.eventSessionIds?.all() ?? []) as Array<{ session_id: string | null }>;
      for (const row of rows) trim(row.session_id);
      trimDeleted();
    },
    compactedThrough,
  };
}
