/**
 * DIRECT — exercises the transaction/snapshot runner split from
 * `packages/coordination/src/store.ts` into
 * `packages/coordination/src/store/tx-runner.ts` (`createStoreTxRunner`:
 * `transaction`, `readSnapshot`, `depth`), which `store.ts` delegates to.
 *
 * State: `caseId` selects one transaction/snapshot boundary scenario;
 * `caseHolds` records the evaluated outcome against an independent expected
 * SQL-boundary oracle.
 * Actions: `checkTxCase`.
 * Bounds: 12 literal scenarios over a fake `SqlDatabase` that records every
 * `exec` call and can fail BEGIN/ROLLBACK/RELEASE pointwise.
 * Properties: readonly bypasses transaction control entirely; top-level
 * transaction emits `BEGIN IMMEDIATE`/`COMMIT` and calls `ensureSidecarPerms`
 * once only on commit; nested transactions use depth-indexed savepoints and
 * release/rollback-to-savepoint with depth restored; failed transactions roll
 * back and rethrow the original error; read snapshots skip when already in a
 * transaction, fall back unwrapped when BEGIN fails, commit/rollback around
 * the callback, and ignore rollback failures while preserving the original
 * error.
 * Exclusions: SQLite statement execution/row results, platform driver,
 * `openCoordStore` connection/PRAGMA/migration/close lifecycle
 * (`store-lifecycle.tla.ts`), concurrent connections sharing a file.
 * @covers packages/coordination/src/store.ts packages/coordination/src/store/tx-runner.ts
 */
import type { SqlDatabase } from '@dirijen/platform';
import { createStoreTxRunner } from '../src/store/tx-runner.ts';

type CaseId =
  | 'readonly_transaction'
  | 'top_commit'
  | 'top_rollback'
  | 'nested_commit'
  | 'nested_rollback_caught'
  | 'nested_rollback_outer_fails'
  | 'snapshot_commit'
  | 'snapshot_rollback'
  | 'snapshot_in_transaction'
  | 'snapshot_begin_fails'
  | 'snapshot_rollback_fails'
  | 'nested_rollback_sql_fails';

let caseId: CaseId | 'none' = 'none';
let caseHolds = true;

interface FakeDb {
  readonly db: SqlDatabase;
  readonly log: string[];
  sidecarCalls: number;
  sidecarHook: () => void;
}

const makeFakeDb = (
  opts: {
    readonly beginFails?: boolean;
    readonly rollbackFails?: boolean;
    readonly releaseFails?: boolean;
  } = {},
): FakeDb => {
  const log: string[] = [];
  const fake: FakeDb = {
    log,
    sidecarCalls: 0,
    sidecarHook: () => {
      fake.sidecarCalls += 1;
    },
    db: {
      prepare() {
        throw new Error('prepare not expected in tx runner');
      },
      exec(sql: string) {
        log.push(sql);
        if (opts.beginFails === true && sql === 'BEGIN;') throw new Error('begin refused');
        if (opts.rollbackFails === true && sql === 'ROLLBACK;') throw new Error('rollback failed');
        if (
          opts.releaseFails === true &&
          (sql.startsWith('ROLLBACK TO SAVEPOINT') || sql.startsWith('RELEASE SAVEPOINT'))
        ) {
          throw new Error('savepoint cleanup failed');
        }
      },
      close() {},
    },
  };
  return fake;
};

const joined = (log: readonly string[]): string => {
  let out = '';
  for (let i = 0; i < log.length; i += 1) {
    out += `${i === 0 ? '' : '|'}${log[i]}`;
  }
  return out;
};

const evaluate = (id: CaseId): boolean => {
  if (id === 'readonly_transaction') {
    const fake = makeFakeDb();
    const runner = createStoreTxRunner({ db: fake.db, readonly: true, ensureSidecarPerms: fake.sidecarHook });
    let innerDepth = -1;
    const result = runner.transaction(() => {
      innerDepth = runner.depth();
      return 7;
    });
    return (
      result === 7 &&
      innerDepth === 0 &&
      fake.log.length === 0 &&
      fake.sidecarCalls === 0 &&
      runner.depth() === 0
    );
  }
  if (id === 'top_commit') {
    const fake = makeFakeDb();
    const runner = createStoreTxRunner({
      db: fake.db,
      readonly: false,
      ensureSidecarPerms: fake.sidecarHook,
    });
    let innerDepth = -1;
    const result = runner.transaction(() => {
      innerDepth = runner.depth();
      return 42;
    });
    return (
      result === 42 &&
      innerDepth === 1 &&
      joined(fake.log) === 'BEGIN IMMEDIATE;|COMMIT;' &&
      fake.sidecarCalls === 1 &&
      runner.depth() === 0
    );
  }
  if (id === 'top_rollback') {
    const fake = makeFakeDb();
    const runner = createStoreTxRunner({
      db: fake.db,
      readonly: false,
      ensureSidecarPerms: fake.sidecarHook,
    });
    let caught = false;
    try {
      runner.transaction(() => {
        throw new Error('boom');
      });
    } catch (error) {
      caught = error instanceof Error && error.message === 'boom';
    }
    return (
      caught &&
      joined(fake.log) === 'BEGIN IMMEDIATE;|ROLLBACK;' &&
      fake.sidecarCalls === 0 &&
      runner.depth() === 0
    );
  }
  if (id === 'nested_commit') {
    const fake = makeFakeDb();
    const runner = createStoreTxRunner({
      db: fake.db,
      readonly: false,
      ensureSidecarPerms: fake.sidecarHook,
    });
    const depths: number[] = [];
    const result = runner.transaction(() => {
      depths.push(runner.depth());
      return runner.transaction(() => {
        depths.push(runner.depth());
        return 'nested';
      });
    });
    return (
      result === 'nested' &&
      depths.length === 2 &&
      depths[0] === 1 &&
      depths[1] === 2 &&
      joined(fake.log) === 'BEGIN IMMEDIATE;|SAVEPOINT coord_sp_1;|RELEASE SAVEPOINT coord_sp_1;|COMMIT;' &&
      fake.sidecarCalls === 1 &&
      runner.depth() === 0
    );
  }
  if (id === 'nested_rollback_caught') {
    const fake = makeFakeDb();
    const runner = createStoreTxRunner({
      db: fake.db,
      readonly: false,
      ensureSidecarPerms: fake.sidecarHook,
    });
    const result = runner.transaction(() => {
      let innerCaught = false;
      try {
        runner.transaction(() => {
          throw new Error('inner');
        });
      } catch {
        innerCaught = true;
      }
      return innerCaught ? 'recovered' : 'missing';
    });
    return (
      result === 'recovered' &&
      joined(fake.log) ===
        'BEGIN IMMEDIATE;|SAVEPOINT coord_sp_1;|ROLLBACK TO SAVEPOINT coord_sp_1;|RELEASE SAVEPOINT coord_sp_1;|COMMIT;' &&
      fake.sidecarCalls === 1 &&
      runner.depth() === 0
    );
  }
  if (id === 'nested_rollback_outer_fails') {
    const fake = makeFakeDb();
    const runner = createStoreTxRunner({
      db: fake.db,
      readonly: false,
      ensureSidecarPerms: fake.sidecarHook,
    });
    let caught = false;
    try {
      runner.transaction(() => {
        runner.transaction(() => {
          throw new Error('inner');
        });
      });
    } catch (error) {
      caught = error instanceof Error && error.message === 'inner';
    }
    return (
      caught &&
      joined(fake.log) ===
        'BEGIN IMMEDIATE;|SAVEPOINT coord_sp_1;|ROLLBACK TO SAVEPOINT coord_sp_1;|RELEASE SAVEPOINT coord_sp_1;|ROLLBACK;' &&
      fake.sidecarCalls === 0 &&
      runner.depth() === 0
    );
  }
  if (id === 'snapshot_commit') {
    const fake = makeFakeDb();
    const runner = createStoreTxRunner({
      db: fake.db,
      readonly: false,
      ensureSidecarPerms: fake.sidecarHook,
    });
    let innerDepth = -1;
    const result = runner.readSnapshot(() => {
      innerDepth = runner.depth();
      return 'rows';
    });
    return (
      result === 'rows' &&
      innerDepth === 1 &&
      joined(fake.log) === 'BEGIN;|COMMIT;' &&
      fake.sidecarCalls === 0 &&
      runner.depth() === 0
    );
  }
  if (id === 'snapshot_rollback') {
    const fake = makeFakeDb();
    const runner = createStoreTxRunner({
      db: fake.db,
      readonly: false,
      ensureSidecarPerms: fake.sidecarHook,
    });
    let caught = false;
    try {
      runner.readSnapshot(() => {
        throw new Error('read failed');
      });
    } catch (error) {
      caught = error instanceof Error && error.message === 'read failed';
    }
    return (
      caught && joined(fake.log) === 'BEGIN;|ROLLBACK;' && fake.sidecarCalls === 0 && runner.depth() === 0
    );
  }
  if (id === 'snapshot_in_transaction') {
    const fake = makeFakeDb();
    const runner = createStoreTxRunner({
      db: fake.db,
      readonly: false,
      ensureSidecarPerms: fake.sidecarHook,
    });
    let snapshotDepth = -1;
    const result = runner.transaction(() =>
      runner.readSnapshot(() => {
        snapshotDepth = runner.depth();
        return 'in-tx';
      }),
    );
    return (
      result === 'in-tx' &&
      snapshotDepth === 1 &&
      joined(fake.log) === 'BEGIN IMMEDIATE;|COMMIT;' &&
      fake.sidecarCalls === 1 &&
      runner.depth() === 0
    );
  }
  if (id === 'snapshot_begin_fails') {
    const fake = makeFakeDb({ beginFails: true });
    const runner = createStoreTxRunner({
      db: fake.db,
      readonly: false,
      ensureSidecarPerms: fake.sidecarHook,
    });
    let innerDepth = -1;
    const result = runner.readSnapshot(() => {
      innerDepth = runner.depth();
      return 'unwrapped';
    });
    return (
      result === 'unwrapped' &&
      innerDepth === 1 &&
      joined(fake.log) === 'BEGIN;' &&
      fake.sidecarCalls === 0 &&
      runner.depth() === 0
    );
  }
  if (id === 'snapshot_rollback_fails') {
    const fake = makeFakeDb({ rollbackFails: true });
    const runner = createStoreTxRunner({
      db: fake.db,
      readonly: false,
      ensureSidecarPerms: fake.sidecarHook,
    });
    let caught = false;
    try {
      runner.readSnapshot(() => {
        throw new Error('original');
      });
    } catch (error) {
      caught = error instanceof Error && error.message === 'original';
    }
    return (
      caught && joined(fake.log) === 'BEGIN;|ROLLBACK;' && fake.sidecarCalls === 0 && runner.depth() === 0
    );
  }
  const fake = makeFakeDb({ releaseFails: true });
  const runner = createStoreTxRunner({ db: fake.db, readonly: false, ensureSidecarPerms: fake.sidecarHook });
  let caught = false;
  try {
    runner.transaction(() => {
      runner.transaction(() => {
        throw new Error('inner');
      });
    });
  } catch (error) {
    caught = error instanceof Error && error.message === 'inner';
  }
  return (
    caught &&
    joined(fake.log) ===
      'BEGIN IMMEDIATE;|SAVEPOINT coord_sp_1;|ROLLBACK TO SAVEPOINT coord_sp_1;|ROLLBACK;' &&
    fake.sidecarCalls === 0 &&
    runner.depth() === 0
  );
};

export const checkTxCase = (id: CaseId) => {
  caseId = id;
  caseHolds = evaluate(id);
};

export const txCasesHold = () => caseId === 'none' || caseHolds;

export const readonlySnapshotNeverStartsTransaction = () => {
  const fake = makeFakeDb();
  const runner = createStoreTxRunner({ db: fake.db, readonly: true, ensureSidecarPerms: fake.sidecarHook });
  const value = runner.readSnapshot(() => 'k');
  return value === 'k' && fake.log.length === 2 && fake.log[0] === 'BEGIN;' && fake.log[1] === 'COMMIT;';
};
