import { closeOwnedResources } from '@dirijen/platform';
import type { AdapterCtx } from '@dirijen/protocol';
import type { StateLock } from './lock.ts';
import { secureDbPermissions } from './lock.ts';
import type { StoreDatabase } from './statements.ts';

export interface StoreCloseResourcesOptions {
  readonly ctx: AdapterCtx;
  readonly database: StoreDatabase;
  readonly flushFailure?: unknown;
  readonly readOnly: boolean;
  /** Final compaction and trim before the checkpoint. */
  readonly applyRetention: () => void;
  readonly stateFile: string;
  readonly stateLock: StateLock;
}

/** Finalize only this store's DB lease, without disguising a failed final write. */
export async function closeStoreResources(options: StoreCloseResourcesOptions): Promise<void> {
  const { ctx, database, flushFailure, readOnly, applyRetention, stateFile, stateLock } = options;
  const { db, handle } = database;
  await closeOwnedResources(
    [
      {
        name: 'event retention',
        close: () => (db && !readOnly ? applyRetention() : undefined),
      },
      { name: 'checkpoint', close: () => (db && !readOnly ? handle?.checkpoint('TRUNCATE') : undefined) },
      {
        name: 'database',
        close: async () => {
          if (!db) return;
          if (handle !== null) await handle.closeAsync();
          else db.close();
        },
      },
      { name: 'permissions', close: () => (!readOnly ? secureDbPermissions(ctx, stateFile) : undefined) },
      { name: 'state lock', close: () => (!readOnly ? stateLock.release() : undefined) },
    ],
    {
      ...(flushFailure !== undefined ? { firstError: flushFailure } : {}),
      label: 'store close',
    },
  );
  // Matches the previous finally cleanup: later calls cannot reuse partial handles.
  database.db = null;
  database.handle = null;
}
