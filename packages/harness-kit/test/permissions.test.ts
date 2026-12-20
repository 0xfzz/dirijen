import assert from 'node:assert/strict';
import { test } from 'node:test';
import { permissionModesFrom } from '../src/index.ts';

test('declaring no modes offers none, rather than inventing them', () => {
  assert.deepEqual(permissionModesFrom(undefined), []);
  assert.deepEqual(permissionModesFrom({}), []);
});

test('derivation is canonical order, not declaration order', () => {
  const modes = permissionModesFrom({ bypass: 'yolo', ask: 'default' });
  assert.deepEqual(
    modes.map((m) => m.id),
    ['ask', 'bypass'],
  );
  assert.equal(modes[0]?.name, undefined, 'UI prose lives in clients, not in core/exec');
});

test('a mode we never anticipated is kept', () => {
  const modes = permissionModesFrom({
    ask: 'default',
    'read-only': '--read-only',
    'zz-audit': '--audit',
  });
  assert.deepEqual(
    modes.map((m) => m.id),
    ['ask', 'read-only', 'zz-audit'],
  );
});
