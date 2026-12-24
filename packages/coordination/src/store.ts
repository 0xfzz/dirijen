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
import { createStoreTxRunner } from './store/tx-runner.ts';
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

  const { transaction, readSnapshot } = createStoreTxRunner({
    db,
    readonly: opts.readonly === true,
    ensureSidecarPerms,
  });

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
