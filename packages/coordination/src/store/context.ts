/**
 * Shared SQLite access seam passed to each aggregate store module.
 */
import type { SqlDatabase } from '@dirijen/platform';

export interface CoordStoreContext {
  readonly db: SqlDatabase;
  readonly readonly: boolean;
  readonly ensureSidecarPerms: () => void;
  readonly transaction: <T>(fn: () => T) => T;
  readonly readSnapshot: <T>(fn: () => T) => T;
}
