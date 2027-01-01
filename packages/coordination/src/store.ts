/**
 * SQLite persistence for coordination primitives (`coord_*` tables).
 *
 * Sits on the `@dirijen/platform` `SqlDriver` port in WAL mode and owns only
 * its own prefixed tables in `<stateDir>/dirijen.db`, alongside `core_*`.
 * Aggregate queries live in `store/` modules; this file owns connection setup,
 * transactions, and composition.
 */

import { openStateDatabase } from '@dirijen/platform';
import { createBudgetStore } from './store/budgets.ts';
import { createCatalogStore } from './store/catalog.ts';
import type { CoordStoreContext } from './store/context.ts';
import type { CoordStore, CoordStoreOptions } from './store/contracts.ts';
import { createDelegationsStore } from './store/delegations.ts';
import { createEventsStore, DEFAULT_EVENT_PRUNE_INTERVAL } from './store/events.ts';
import { createLeasesStore } from './store/leases.ts';
import { createMessagesStore } from './store/messages.ts';
import { createParticipantsStore } from './store/participants.ts';
import { createRunsStore } from './store/runs.ts';
import { COORD_SCHEMA } from './store/schema.ts';
import { createStateStore } from './store/state.ts';
import { createStoreTxRunner } from './store/tx-runner.ts';
import { createWorkspacesStore } from './store/workspaces.ts';

export type { LeaseRecord, QueuedBriefPayload } from './store/rows.ts';
export type { CoordStore, CoordStoreOptions };

export const DEFAULT_COORD_EVENT_RETENTION = 10_000;

export function openCoordStore(opts: CoordStoreOptions): CoordStore {
  const ownsDb = opts.db === undefined;
  if (ownsDb && !opts.path) throw new Error('openCoordStore requires either path or db');
  const database = openStateDatabase({
    ...(opts.path !== undefined ? { path: opts.path } : {}),
    ...(opts.db !== undefined ? { db: opts.db } : {}),
    ...(opts.driver !== undefined ? { driver: opts.driver } : {}),
    readonly: opts.readonly === true,
    schemaSql: COORD_SCHEMA.schemaSql,
    steps: COORD_SCHEMA.steps,
    lenientPragmas: true,
  });
  const db = database.db;
  const retainEvents = Math.max(1, Math.floor(opts.retainEvents ?? DEFAULT_COORD_EVENT_RETENTION));
  const eventPruneInterval = Math.max(1, Math.floor(opts.eventPruneInterval ?? DEFAULT_EVENT_PRUNE_INTERVAL));

  const ensureSidecarPerms = (): void => {
    database.ensureSidecarPermissions();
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

  const stateStore = createStateStore(ctx);

  return {
    ...createRunsStore(ctx),
    ...createParticipantsStore(ctx),
    ...createMessagesStore(ctx),
    ...createEventsStore(ctx, retainEvents, eventPruneInterval),
    ...createLeasesStore(ctx),
    ...createWorkspacesStore(ctx),
    ...createCatalogStore(ctx),
    ...createBudgetStore(ctx),
    ...createDelegationsStore(ctx),
    ...stateStore,
    transaction,
    close() {
      database.close();
    },
  };
}

export { DEFAULT_EVENT_PRUNE_INTERVAL } from './store/events.ts';
export { leaseClaimsFromRecord, parseRecord } from './store/rows.ts';
