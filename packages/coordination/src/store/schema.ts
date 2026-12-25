/**
 * Coordination schema bootstrap and migration binding.
 *
 * The canonical DDL/migration plan lives in `schema-plan.ts`; execution and
 * permission hardening delegate to the shared `@dirijen/platform` state
 * database helpers so runtime, web, and coordination share one policy.
 */

import { applyStateSchema, type SqlDatabase, secureStateDatabasePermissionsSync } from '@dirijen/platform';
import { COORD_SCHEMA_SQL, COORD_SCHEMA_STEPS } from './schema-plan.ts';

export const COORD_SCHEMA = {
  schemaSql: COORD_SCHEMA_SQL,
  steps: COORD_SCHEMA_STEPS,
} as const;

export function runMigrations(db: SqlDatabase): void {
  applyStateSchema(db, COORD_SCHEMA_SQL, COORD_SCHEMA_STEPS);
}

export function chmodDbBestEffort(path: string): void {
  secureStateDatabasePermissionsSync(path);
}
