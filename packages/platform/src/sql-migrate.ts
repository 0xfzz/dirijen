/**
 * Small SQLite migration helpers shared by core, web, and coordination stores.
 */
import type { SqlDatabase } from './sql.ts';

const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;

function assertIdentifier(label: string, value: string): void {
  if (!IDENTIFIER.test(value)) {
    throw new Error(`invalid SQL identifier for ${label}: ${value}`);
  }
}

/** Column names for `table`, in declaration order. */
export function tableColumns(db: SqlDatabase, table: string): string[] {
  assertIdentifier('table', table);
  const rows = db.prepare(`PRAGMA table_info(${table})`).all() as Array<Record<string, unknown>>;
  return rows.map((row) => row['name']).filter((name): name is string => typeof name === 'string');
}

/** Add `column` to `table` when an older database lacks it. */
export function ensureColumn(db: SqlDatabase, table: string, column: string, definition: string): boolean {
  assertIdentifier('table', table);
  assertIdentifier('column', column);
  if (tableColumns(db, table).includes(column)) return false;
  db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  return true;
}
