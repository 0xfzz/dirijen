/**
 * Shared SQLite state-database bootstrap (Node/Bun defaults).
 *
 * Hosts (runtime, coordination, web) open their `dirijen.db` through
 * `openStateDatabase` so pragmas, additive migrations, and owner-only `0600`
 * permissions on the db/`-wal`/`-shm` files stay consistent everywhere.
 */
import { dirname } from 'node:path';
import type { FileSystem } from '@dirijen/protocol';
import { nodeFileSystem } from './fs.ts';
import { createDefaultSqlDriver } from './sqlite-driver.ts';
import {
  openStateDatabaseCore,
  STATE_DATABASE_FILE_MODE,
  STATE_DATABASE_SIDECAR_SUFFIXES,
  type StateDatabase,
  type StateDatabaseFs,
  type StateDatabaseOptions,
} from './state-database-core.ts';

export {
  applyStateDatabasePragmas,
  applyStateSchema,
  checkpointStateDatabase,
  DEFAULT_STATE_DATABASE_PRAGMAS,
  type SqlSchemaStep,
  STATE_DATABASE_DIR_MODE,
  STATE_DATABASE_FILE_MODE,
  STATE_DATABASE_SIDECAR_SUFFIXES,
  type StateDatabase,
  type StateDatabaseFs,
  type StateDatabaseOptions,
  type StateDatabasePragmas,
} from './state-database-core.ts';

/** Open/initialize a state database with the default `bun:sqlite` driver and FS binding. */
export function openStateDatabase(opts: StateDatabaseOptions = {}): StateDatabase {
  return openStateDatabaseCore(opts, {
    driver: opts.driver ?? createDefaultSqlDriver(),
    fs: opts.fs ?? nodeFileSystem,
    dirname,
  });
}

/** Tighten `db`, `-wal`, and `-shm` to `0600` through the canonical `FileSystem` port. */
export async function secureStateDatabasePermissions(
  dbPath: string | null | undefined,
  fs: Pick<FileSystem, 'chmodIfExists'> = nodeFileSystem,
  mode: number = STATE_DATABASE_FILE_MODE,
): Promise<void> {
  if (
    dbPath === null ||
    dbPath === undefined ||
    dbPath === ':memory:' ||
    dbPath.startsWith('file::memory:')
  ) {
    return;
  }
  for (const suffix of STATE_DATABASE_SIDECAR_SUFFIXES) {
    try {
      await fs.chmodIfExists(`${dbPath}${suffix}`, mode);
    } catch {
      // Best effort on platforms/filesystems where chmod is unavailable.
    }
  }
}

/** Synchronous permissions helper for sync stores (best effort through the platform FS binding). */
export function secureStateDatabasePermissionsSync(
  dbPath: string | null | undefined,
  fs: StateDatabaseFs = nodeFileSystem,
  mode: number = STATE_DATABASE_FILE_MODE,
): void {
  if (
    dbPath === null ||
    dbPath === undefined ||
    dbPath === ':memory:' ||
    dbPath.startsWith('file::memory:')
  ) {
    return;
  }
  for (const suffix of STATE_DATABASE_SIDECAR_SUFFIXES) {
    const file = `${dbPath}${suffix}`;
    if (!fs.existsSync(file)) continue;
    try {
      fs.chmodSync(file, mode);
    } catch {
      // Best effort on platforms/filesystems where chmod is unavailable.
    }
  }
}
