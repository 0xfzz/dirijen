/**
 * DIRECT — exercises the SQLite event-log aggregate in
 * `packages/coordination/src/store/events.ts` (`createEventsStore`:
 * `appendEvent`, `readEvents`, `headSeq`) against a fake `SqlDatabase` that
 * emulates only the event statement shapes and evaluates WHERE predicates
 * against in-memory rows.
 *
 * State: `caseId` selects one event-log scenario; `caseHolds` records the
 * evaluated result against an independent row-filter oracle.
 * Actions: `checkEventsCase`.
 * Bounds: 10 literal scenarios over at most 6 seeded rows; retention limits
 * 2..4; one case replays the 1000-append periodic-prune counter.
 * Properties: readonly append returns seq 0 without writing; append persists
 * type/root/subject/data/ts and omits absent optional fields; periodic pruning
 * runs on the 1000-write counter or `seq > retain && seq % 1000 === 0`, retains
 * exactly the latest `retainEvents` rows, and never prunes before a threshold;
 * readEvents clamps `afterSeq`/`limit` (limit >= 1), applies beforeSeq/root/
 * type-list/subject filters in SQL, reads tail windows in descending-limit
 * then ascending order, reports `truncated` when an older in-filter row exists
 * or the log window was pruned before the returned/afterSeq position, and
 * `headSeq` returns the max seq (0 when empty).
 * Exclusions: real SQLite engine/autoincrement semantics, schema DDL
 * (`store-schema.tla.ts`), row decoder standalone edges (`store-rows.tla.ts`),
 * WAL sidecar chmod timing (`store-lifecycle.tla.ts`), transaction wrapper
 * (`store-tx.tla.ts`), concurrent appenders.
 * @covers packages/coordination/src/store/events.ts
 */
import type { SqlDatabase, SqlRunResult } from '@dirijen/platform';
import type { CoordStoreContext } from '../src/store/context.ts';
import { createEventsStore } from '../src/store/events.ts';

type CaseId =
  | 'readonly_append'
  | 'append_roundtrip_optional_fields'
  | 'read_filters'
  | 'tail_and_before_windows'
  | 'truncated_pruned_window'
  | 'empty_log'
  | 'prune_on_seq_multiple'
  | 'no_prune_below_threshold'
  | 'prune_on_write_counter'
  | 'head_seq';

let caseId: CaseId | 'none' = 'none';
let caseHolds = true;

interface EventRow {
  seq: number;
  type: string;
  root_id: string | null;
  subject_id: string | null;
  data_json: string;
  ts: number;
}

interface FakeEventsDb {
  db: SqlDatabase;
  rows: EventRow[];
  nextSeq: number;
  deleteCalls: number;
  insertCalls: number;
  prepared: string[];
}

const makeEventsDb = (seed: readonly EventRow[], nextSeq: number): FakeEventsDb => {
  const fake: FakeEventsDb = {
    rows: [...seed],
    nextSeq,
    deleteCalls: 0,
    insertCalls: 0,
    prepared: [],
    db: null as unknown as SqlDatabase,
  };
  const applyWhere = (
    sql: string,
    params: readonly unknown[],
    source: readonly EventRow[],
  ): { rows: EventRow[]; consumed: number } => {
    let rows = [...source];
    let index = 0;
    if (sql.includes('seq > ?')) {
      const after = Number(params[index]);
      index += 1;
      rows = rows.filter((row) => row.seq > after);
    }
    if (sql.includes('seq < ?')) {
      const before = Number(params[index]);
      index += 1;
      rows = rows.filter((row) => row.seq < before);
    }
    if (sql.includes('root_id = ?')) {
      const root = params[index];
      index += 1;
      rows = rows.filter((row) => row.root_id === root);
    }
    if (sql.includes('type IN (')) {
      const match = /type IN \(([^)]*)\)/.exec(sql);
      const count = match === null ? 0 : (match[1]?.split('?').length ?? 1) - 1;
      const allowed = params.slice(index, index + count);
      index += count;
      rows = rows.filter((row) => allowed.includes(row.type));
    }
    if (sql.includes('subject_id = ?')) {
      const subject = params[index];
      index += 1;
      rows = rows.filter((row) => row.subject_id === subject);
    }
    return { rows, consumed: index };
  };
  const sortAsc = (rows: readonly EventRow[]): EventRow[] => [...rows].sort((a, b) => a.seq - b.seq);
  const rawRows = (rows: readonly EventRow[]): Record<string, unknown>[] =>
    rows.map((row) => ({
      seq: row.seq,
      type: row.type,
      root_id: row.root_id,
      subject_id: row.subject_id,
      data_json: row.data_json,
      ts: row.ts,
    }));
  const emptyResult = (): SqlRunResult => ({ changes: 0, lastInsertRowid: 0 });

  fake.db = {
    prepare(sql: string) {
      fake.prepared.push(sql);
      if (sql.includes('INSERT INTO coord_events')) {
        return {
          run(...params: unknown[]) {
            fake.insertCalls += 1;
            const seq = fake.nextSeq;
            fake.nextSeq += 1;
            fake.rows.push({
              seq,
              type: String(params[0]),
              root_id: params[1] === null ? null : String(params[1]),
              subject_id: params[2] === null ? null : String(params[2]),
              data_json: String(params[3]),
              ts: Number(params[4]),
            });
            return { changes: 1, lastInsertRowid: seq };
          },
          get() {
            return undefined;
          },
          all() {
            return [];
          },
        };
      }
      if (sql.includes('DELETE FROM coord_events WHERE seq IN')) {
        return {
          run(...params: unknown[]) {
            fake.deleteCalls += 1;
            const offset = Number(params[0]);
            const sortedDesc = [...fake.rows].sort((a, b) => b.seq - a.seq);
            const keep = sortedDesc.slice(0, Math.max(0, offset));
            const keepSet = new Set(keep.map((row) => row.seq));
            const before = fake.rows.length;
            fake.rows = fake.rows.filter((row) => keepSet.has(row.seq));
            return { changes: before - fake.rows.length, lastInsertRowid: 0 };
          },
          get() {
            return undefined;
          },
          all() {
            return [];
          },
        };
      }
      if (sql.includes('SELECT * FROM (SELECT * FROM coord_events')) {
        return {
          all(...params: unknown[]) {
            const limitMatch = /LIMIT (\d+)\)/.exec(sql);
            const limit = limitMatch === null ? 0 : Number(limitMatch[1]);
            const { rows, consumed } = applyWhere(sql, params, fake.rows);
            if (consumed !== params.length) throw new Error('tail param mismatch');
            const desc = [...rows].sort((a, b) => b.seq - a.seq).slice(0, limit);
            return rawRows(sortAsc(desc));
          },
          get() {
            return undefined;
          },
          run() {
            return emptyResult();
          },
        };
      }
      if (sql.includes('SELECT 1 FROM coord_events')) {
        return {
          get(...params: unknown[]) {
            const where = sql.slice(0, sql.indexOf(' AND seq < ? LIMIT 1'));
            const { rows, consumed } = applyWhere(where, params.slice(0, -1), fake.rows);
            if (consumed !== params.length - 1) throw new Error('hasOlder param mismatch');
            const cutoff = Number(params[params.length - 1]);
            const found = rows.find((row) => row.seq < cutoff);
            return found === undefined ? undefined : { one: 1 };
          },
          all() {
            return [];
          },
          run() {
            return emptyResult();
          },
        };
      }
      if (sql.includes('SELECT COALESCE(MAX(seq), 0) AS head, COALESCE(MIN(seq), 0) AS minSeq')) {
        return {
          get() {
            let head = 0;
            let minSeq = 0;
            if (fake.rows.length > 0) {
              head = Math.max(...fake.rows.map((row) => row.seq));
              minSeq = Math.min(...fake.rows.map((row) => row.seq));
            }
            return { head, minSeq };
          },
          all() {
            return [];
          },
          run() {
            return emptyResult();
          },
        };
      }
      if (sql.includes('SELECT COALESCE(MAX(seq), 0) AS head FROM coord_events')) {
        return {
          get() {
            return { head: fake.rows.length === 0 ? 0 : Math.max(...fake.rows.map((row) => row.seq)) };
          },
          all() {
            return [];
          },
          run() {
            return emptyResult();
          },
        };
      }
      if (sql.includes('SELECT * FROM coord_events WHERE')) {
        return {
          all(...params: unknown[]) {
            const { rows, consumed } = applyWhere(sql, params, fake.rows);
            if (consumed !== params.length) throw new Error('read param mismatch');
            const sorted = sortAsc(rows);
            const limitMatch = /LIMIT (\d+)$/.exec(sql);
            const limited = limitMatch === null ? sorted : sorted.slice(0, Number(limitMatch[1]));
            return rawRows(limited);
          },
          get() {
            return undefined;
          },
          run() {
            return emptyResult();
          },
        };
      }
      throw new Error(`fake events db: unrecognized SQL ${sql}`);
    },
    exec() {},
    close() {},
  };
  return fake;
};

const makeContext = (db: SqlDatabase, readonly: boolean, sidecar: { calls: number }): CoordStoreContext => ({
  db,
  readonly,
  ensureSidecarPerms: () => {
    sidecar.calls += 1;
  },
  transaction: <T>(fn: () => T): T => fn(),
  readSnapshot: <T>(fn: () => T): T => fn(),
});

const row = (
  seq: number,
  type: string,
  rootId: string | null,
  subjectId: string | null,
  ts = seq,
): EventRow => ({
  seq,
  type,
  root_id: rootId,
  subject_id: subjectId,
  data_json: JSON.stringify({ seq }),
  ts,
});

const seededRows = (): EventRow[] => [
  row(1, 'run.created', 'r1', 's1'),
  row(2, 'message.question', 'r1', 's2'),
  row(3, 'participant.settled', 'r2', 's1'),
  row(4, 'run.updated', 'r1', null),
  row(5, 'message.question', 'r2', 's2'),
  row(6, 'participant.settled', 'r1', 's1'),
];

const seqs = (events: readonly { readonly seq: number }[]): string => events.map((e) => e.seq).join(',');

const evaluate = (id: CaseId): boolean => {
  if (id === 'readonly_append') {
    const fake = makeEventsDb([], 1);
    const sidecar = { calls: 0 };
    const store = createEventsStore(makeContext(fake.db, true, sidecar), 3);
    const withOptional = store.appendEvent({
      type: 'run.created',
      rootId: 'r1' as never,
      subjectId: 's1',
      data: { a: 1 },
      ts: 10,
    });
    const minimal = store.appendEvent({ type: 'run.updated', data: {}, ts: 11 });
    return (
      withOptional.seq === 0 &&
      withOptional.rootId === 'r1' &&
      withOptional.subjectId === 's1' &&
      withOptional.data['a'] === 1 &&
      withOptional.ts === 10 &&
      minimal.seq === 0 &&
      !('rootId' in minimal) &&
      !('subjectId' in minimal) &&
      fake.rows.length === 0 &&
      fake.insertCalls === 0 &&
      sidecar.calls === 0
    );
  }
  if (id === 'append_roundtrip_optional_fields') {
    const fake = makeEventsDb([], 7);
    const sidecar = { calls: 0 };
    const store = createEventsStore(makeContext(fake.db, false, sidecar), 3);
    const first = store.appendEvent({
      type: 'run.created',
      rootId: 'r1' as never,
      subjectId: 's1',
      data: { a: 1 },
      ts: 10,
    });
    const second = store.appendEvent({ type: 'run.updated', data: { b: 2 }, ts: 11 });
    return (
      first.seq === 7 &&
      first.rootId === 'r1' &&
      first.subjectId === 's1' &&
      first.data['a'] === 1 &&
      second.seq === 8 &&
      !('rootId' in second) &&
      !('subjectId' in second) &&
      second.data['b'] === 2 &&
      fake.insertCalls === 2 &&
      fake.rows.length === 2 &&
      fake.rows[0]?.root_id === 'r1' &&
      fake.rows[0]?.subject_id === 's1' &&
      fake.rows[1]?.root_id === null &&
      fake.rows[1]?.subject_id === null &&
      sidecar.calls === 2 &&
      store.headSeq() === 8
    );
  }
  if (id === 'read_filters') {
    const fake = makeEventsDb(seededRows(), 7);
    const sidecar = { calls: 0 };
    const store = createEventsStore(makeContext(fake.db, false, sidecar), 3);
    const all = store.readEvents();
    const after = store.readEvents({ afterSeq: 2 });
    const byRoot = store.readEvents({ rootId: 'r1' as never });
    const byType = store.readEvents({ types: ['message.question', 'run.updated'] });
    const bySubject = store.readEvents({ subjectId: 's1' });
    const combined = store.readEvents({
      afterSeq: 1,
      beforeSeq: 7,
      rootId: 'r1' as never,
      types: ['participant.settled', 'message.question'],
      subjectId: 's1',
    });
    return (
      seqs(all.events) === '1,2,3,4,5,6' &&
      all.headSeq === 6 &&
      all.truncated === false &&
      seqs(after.events) === '3,4,5,6' &&
      seqs(byRoot.events) === '1,2,4,6' &&
      seqs(byType.events) === '2,4,5' &&
      seqs(bySubject.events) === '1,3,6' &&
      seqs(combined.events) === '6' &&
      combined.truncated === false
    );
  }
  if (id === 'tail_and_before_windows') {
    const fake = makeEventsDb(seededRows(), 7);
    const sidecar = { calls: 0 };
    const store = createEventsStore(makeContext(fake.db, false, sidecar), 3);
    const tailTwo = store.readEvents({ tail: true, limit: 2 });
    const beforeTwo = store.readEvents({ beforeSeq: 5, limit: 2 });
    const limitZero = store.readEvents({ limit: 0 });
    const afterBeyond = store.readEvents({ afterSeq: 99 });
    return (
      seqs(tailTwo.events) === '5,6' &&
      tailTwo.truncated === true &&
      tailTwo.headSeq === 6 &&
      seqs(beforeTwo.events) === '3,4' &&
      beforeTwo.truncated === true &&
      seqs(limitZero.events) === '1' &&
      limitZero.truncated === false &&
      afterBeyond.events.length === 0 &&
      afterBeyond.truncated === false &&
      afterBeyond.headSeq === 6
    );
  }
  if (id === 'truncated_pruned_window') {
    const fake = makeEventsDb(
      [row(5, 'a', 'r1', 's1'), row(6, 'b', 'r1', 's1'), row(7, 'a', 'r1', 's2'), row(8, 'b', 'r1', 's2')],
      9,
    );
    const sidecar = { calls: 0 };
    const store = createEventsStore(makeContext(fake.db, false, sidecar), 3);
    const fromZero = store.readEvents();
    const fromThree = store.readEvents({ afterSeq: 3 });
    const fromFour = store.readEvents({ afterSeq: 4 });
    const tailAll = store.readEvents({ tail: true, limit: 4 });
    const tailFiltered = store.readEvents({ types: ['a'], tail: true, limit: 2 });
    const beforeFive = store.readEvents({ beforeSeq: 6, limit: 1 });
    return (
      seqs(fromZero.events) === '5,6,7,8' &&
      fromZero.truncated === true &&
      seqs(fromThree.events) === '5,6,7,8' &&
      fromThree.truncated === true &&
      seqs(fromFour.events) === '5,6,7,8' &&
      fromFour.truncated === false &&
      seqs(tailAll.events) === '5,6,7,8' &&
      tailAll.truncated === true &&
      seqs(tailFiltered.events) === '5,7' &&
      tailFiltered.truncated === true &&
      seqs(beforeFive.events) === '5' &&
      beforeFive.truncated === true
    );
  }
  if (id === 'empty_log') {
    const fake = makeEventsDb([], 1);
    const sidecar = { calls: 0 };
    const store = createEventsStore(makeContext(fake.db, false, sidecar), 3);
    const read = store.readEvents();
    const tail = store.readEvents({ tail: true, limit: 2 });
    return (
      read.headSeq === 0 &&
      read.events.length === 0 &&
      read.truncated === false &&
      tail.events.length === 0 &&
      tail.truncated === false &&
      store.headSeq() === 0
    );
  }
  if (id === 'prune_on_seq_multiple') {
    const fake = makeEventsDb(
      [row(1, 'a', 'r1', null), row(2, 'b', 'r1', null), row(3, 'c', 'r1', null)],
      1000,
    );
    const sidecar = { calls: 0 };
    const store = createEventsStore(makeContext(fake.db, false, sidecar), 3);
    store.appendEvent({ type: 'd', data: {}, ts: 1 });
    return (
      fake.deleteCalls === 1 &&
      fake.rows.length === 3 &&
      seqs(fake.rows) === '2,3,1000' &&
      fake.rows[2]?.type === 'd'
    );
  }
  if (id === 'no_prune_below_threshold') {
    const fake = makeEventsDb(
      [row(1, 'a', 'r1', null), row(2, 'b', 'r1', null), row(3, 'c', 'r1', null)],
      500,
    );
    const sidecar = { calls: 0 };
    const store = createEventsStore(makeContext(fake.db, false, sidecar), 2);
    store.appendEvent({ type: 'd', data: {}, ts: 1 });
    return fake.deleteCalls === 0 && fake.rows.length === 4 && seqs(fake.rows) === '1,2,3,500';
  }
  if (id === 'prune_on_write_counter') {
    const fake = makeEventsDb([], 1);
    const sidecar = { calls: 0 };
    const store = createEventsStore(makeContext(fake.db, false, sidecar), 10000);
    for (let i = 0; i < 999; i += 1) store.appendEvent({ type: 'a', data: { i }, ts: i });
    const beforePrune = fake.deleteCalls;
    store.appendEvent({ type: 'b', data: {}, ts: 999 });
    return (
      beforePrune === 0 && fake.deleteCalls === 1 && fake.rows.length === 1000 && fake.rows[999]?.type === 'b'
    );
  }
  const fake = makeEventsDb([row(2, 'a', 'r1', null, 4), row(9, 'b', 'r2', 's1', 8)], 10);
  const sidecar = { calls: 0 };
  const store = createEventsStore(makeContext(fake.db, false, sidecar), 3);
  const appended = store.appendEvent({ type: 'c', data: {}, ts: 12 });
  return (
    appended.seq === 10 &&
    store.headSeq() === 10 &&
    store.readEvents({ afterSeq: 9 }).events.length === 1 &&
    store.readEvents({ afterSeq: 9 }).events[0]?.ts === 12
  );
};

export const checkEventsCase = (id: CaseId) => {
  caseId = id;
  caseHolds = evaluate(id);
};

export const eventsCasesHold = () => caseId === 'none' || caseHolds;

export const headSeqMatchesMaxStoredSeq = () => {
  const fake = makeEventsDb([row(4, 'a', 'r1', null), row(12, 'b', 'r1', null)], 13);
  const sidecar = { calls: 0 };
  const store = createEventsStore(makeContext(fake.db, false, sidecar), 3);
  return store.headSeq() === 12;
};
