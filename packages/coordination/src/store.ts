/**
 * SQLite persistence for coordination primitives (`coord_*` tables).
 *
 * Sits on the `@dirijen/platform` `SqlDriver` port in WAL mode and owns only
 * its own prefixed tables in `<stateDir>/dirijen.db`, alongside `core_*`.
 * Aggregate queries live in `store/` modules; this file owns connection setup,
 * transactions, and composition.
 */

import { dirname } from 'node:path';
import { createDefaultSqlDriver, openSqlDatabase, type SqlDatabase } from '@dirijen/platform';
import { existsSync, mkdirSync } from '@dirijen/platform/fs';
import { createCatalogStore } from './store/catalog.ts';
import type { CoordStoreContext } from './store/context.ts';
import type { CoordStore, CoordStoreOptions } from './store/contracts.ts';
import { createEventsStore } from './store/events.ts';
import { createLeasesStore } from './store/leases.ts';
import { createMessagesStore } from './store/messages.ts';
import { createParticipantsStore } from './store/participants.ts';
import { createRunsStore } from './store/runs.ts';
import { chmodDbBestEffort, runMigrations } from './store/schema.ts';
import { createStateStore } from './store/state.ts';
import { createWorkspacesStore } from './store/workspaces.ts';

export type { LeaseRecord, QueuedBriefPayload } from './store/rows.ts';
export type { CoordStore, CoordStoreOptions };

const MAX_COORD_EVENTS = 10_000;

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

  const ctx: CoordStoreContext = {
    db,
    readonly: opts.readonly === true,
    ensureSidecarPerms,
    transaction,
    readSnapshot,
  };

  const stateStore = createStateStore({
    db,
    readOnly: opts.readonly === true,
    transaction,
    ensureSidecarPerms,
  });

  return {
    ...createRunsStore(ctx),
    ...createParticipantsStore(ctx),
    ...createMessagesStore(ctx),
    ...createEventsStore(ctx, retainEvents),
    ...createLeasesStore(ctx),
    ...createWorkspacesStore(ctx),
    ...createCatalogStore(ctx),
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
