/**
 * Coordination SQLite schema and additive migrations.
 */

import { ensureColumn, type SqlDatabase } from '@dirijen/platform';
import { chmodSync, existsSync } from '@dirijen/platform/fs';
import { COORD_SCHEMA_STEPS } from './schema-plan.ts';

export function runMigrations(db: SqlDatabase): void {
  for (const step of COORD_SCHEMA_STEPS) {
    if (step.kind === 'sql') {
      db.exec(step.sql);
    } else {
      ensureColumn(db, step.table, step.column, step.definition);
    }
  }
}

export function chmodDbBestEffort(path: string): void {
  for (const suffix of ['', '-wal', '-shm']) {
    const file = `${path}${suffix}`;
    if (existsSync(file)) {
      try {
        chmodSync(file, 0o600);
      } catch {
        // Best effort on platforms where chmod is a no-op.
      }
    }
  }
}
