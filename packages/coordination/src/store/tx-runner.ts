/**
 * Pure SQLite transaction/snapshot runner split from `store.ts` so the nested
 * savepoint and read-snapshot boundaries can be model-checked with a fake
 * `SqlDatabase`.
 */
import type { SqlDatabase } from '@dirijen/platform';

export interface StoreTxRunnerDeps {
  readonly db: SqlDatabase;
  readonly readonly: boolean;
  readonly ensureSidecarPerms: () => void;
}

export interface StoreTxRunner {
  readonly transaction: <T>(fn: () => T) => T;
  readonly readSnapshot: <T>(fn: () => T) => T;
  readonly depth: () => number;
}

export function createStoreTxRunner(deps: StoreTxRunnerDeps): StoreTxRunner {
  const { db, readonly, ensureSidecarPerms } = deps;
  let txDepth = 0;

  const transaction = <T>(fn: () => T): T => {
    if (readonly) return fn();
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

  return { transaction, readSnapshot, depth: () => txDepth };
}
