/**
 * DIRECT — exercises `packages/platform/src/sql-migrate.ts` (`IDENTIFIER`,
 * `assertIdentifier`, `tableColumns`, `ensureColumn`). `src/sql.ts` is a pure
 * structural contract with no runtime code; the SQL identifier guard from the
 * platform SQL target lives in `sql-migrate.ts`, which imports only the
 * interface type from `sql.ts` and is loaded directly here.
 *
 * State: `table`, `column`, `existing` select identifier and column-existence
 * cases.
 * Bounds: 6 table names, 6 column names, column either present or missing.
 * No constraints or symmetry reductions.
 * Exclusions: real `bun:sqlite` driver behavior, full migration ordering,
 * SQL execution beyond the generated PRAGMA / ALTER statements.
 */
import type { SqlDatabase, SqlRunResult } from '../src/sql.ts';
import { ensureColumn, tableColumns } from '../src/sql-migrate.ts';

type TableChoice =
  | 'items'
  | '__proto__'
  | 'Items_2'
  | ''
  | '1items'
  | 'items-list'
  | 'items; DROP TABLE items';

type ColumnChoice = 'name' | 'a_b' | '_x' | '' | '1col' | 'column-name' | 'x; SELECT 1';

type ExistingChoice = 'missing' | 'present';

let table: TableChoice = 'items';
let column: ColumnChoice = 'name';
let existing: ExistingChoice = 'missing';

export const chooseTable = (next: TableChoice) => {
  table = next;
};

export const chooseColumn = (next: ColumnChoice) => {
  column = next;
};

export const chooseExisting = (next: ExistingChoice) => {
  existing = next;
};

const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;

function isValidIdentifier(value: string): boolean {
  return IDENTIFIER.test(value);
}

interface FakeCalls {
  prepared: string;
  executed: string;
  execCount: number;
}

function makeDatabase(rows: readonly string[], calls: FakeCalls): SqlDatabase {
  const result: SqlRunResult = { changes: 0, lastInsertRowid: 0 };
  return {
    prepare(sql: string) {
      calls.prepared = sql;
      return {
        get() {
          return undefined;
        },
        all() {
          return rows.map((name) => ({ name }));
        },
        run() {
          return result;
        },
      };
    },
    exec(sql: string) {
      calls.executed = sql;
      calls.execCount += 1;
    },
    close() {},
  };
}

function freshCalls(): FakeCalls {
  return { prepared: '', executed: '', execCount: 0 };
}

function caught(fn: () => void): boolean {
  try {
    fn();
    return false;
  } catch {
    return true;
  }
}

export const tableColumnsValidatesIdentifierBeforePreparing = () => {
  const calls = freshCalls();
  const db = makeDatabase(existing === 'present' ? [column] : [], calls);
  const valid = isValidIdentifier(table);
  if (!valid) {
    if (
      !caught(() => {
        tableColumns(db, table);
      })
    ) {
      return false;
    }
    return calls.prepared === '' && calls.execCount === 0;
  }
  const names = tableColumns(db, table);
  if (calls.prepared !== `PRAGMA table_info(${table})`) return false;
  const expected = existing === 'present' ? [column] : [];
  if (names.length !== expected.length) return false;
  for (let index = 0; index < names.length; index += 1) {
    if (names[index] !== expected[index]) return false;
  }
  return calls.execCount === 0;
};

export const ensureColumnValidatesBothIdentifiers = () => {
  const calls = freshCalls();
  const db = makeDatabase(existing === 'present' ? [column] : [], calls);
  const valid = isValidIdentifier(table) && isValidIdentifier(column);
  if (!valid) {
    if (
      !caught(() => {
        ensureColumn(db, table, column, 'TEXT');
      })
    ) {
      return false;
    }
    return calls.executed === '' && calls.execCount === 0;
  }
  const added = ensureColumn(db, table, column, 'TEXT');
  const expectedSql = `ALTER TABLE ${table} ADD COLUMN ${column} TEXT`;
  if (existing === 'present') {
    return added === false && calls.execCount === 0 && calls.executed === '';
  }
  return added === true && calls.execCount === 1 && calls.executed === expectedSql;
};

export const identifierPresentationRejectsInjectionShapes = () =>
  !isValidIdentifier('items; DROP TABLE items') &&
  !isValidIdentifier('x; SELECT 1') &&
  !isValidIdentifier('') &&
  !isValidIdentifier('1items') &&
  !isValidIdentifier('items-list') &&
  !isValidIdentifier('column-name') &&
  isValidIdentifier('__proto__') &&
  isValidIdentifier('a_b') &&
  isValidIdentifier('Items_2');
