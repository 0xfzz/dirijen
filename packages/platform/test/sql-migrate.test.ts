import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ensureColumn, tableColumns } from '../src/sql-migrate.ts';
import { createDefaultSqlDriver } from '../src/sqlite-driver.ts';

test('ensureColumn adds only missing columns and validates identifiers', () => {
  const db = createDefaultSqlDriver().open(':memory:');
  try {
    db.exec('CREATE TABLE items (id TEXT PRIMARY KEY)');
    assert.deepEqual(tableColumns(db, 'items'), ['id']);
    assert.equal(ensureColumn(db, 'items', 'title', 'TEXT'), true);
    assert.equal(ensureColumn(db, 'items', 'title', 'TEXT'), false);
    assert.deepEqual(tableColumns(db, 'items'), ['id', 'title']);
    assert.throws(() => ensureColumn(db, 'items; DROP TABLE items', 'x', 'TEXT'), /invalid SQL identifier/);
    assert.throws(() => tableColumns(db, 'items; DROP TABLE items'), /invalid SQL identifier/);
  } finally {
    db.close();
  }
});
