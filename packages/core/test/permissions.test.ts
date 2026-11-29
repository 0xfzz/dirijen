/**
 * Permission modes — the autonomy vocabulary, exposed through interface B.
 *
 * `permissionModes?()` was declared on the adapter port and implemented by nobody,
 * and `AdapterInfo` had no `permissions` field, so every consumer had to hardcode a
 * harness's vocabulary — what the adapter contract forbids.
 *
 * Pinned at both ends: the pure derivation, and the public list()/get() view. The
 * second half matters because those were two hand-written copies of one literal,
 * which is how the field went missing.
 */

import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { test } from 'node:test';
import { createDirijen, type Dirijen } from '@dirijen/core';
import type { AdapterSpec } from '@dirijen/core/adapter';
import {
  CANONICAL_PERMISSION_MODES,
  PERMISSION_MODE_IDS,
  permissionModesFrom,
} from '../src/data/permissions.ts';
import { fakeSpec } from './helpers.ts';

async function boot(t: TestContext, adapterSpecs: AdapterSpec[] = []): Promise<Dirijen> {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-modes-'));
  const dirijen = await createDirijen({ stateDir: dir, adapterSpecs });
  t.after(async () => {
    await dirijen.close();
    await rm(dir, { recursive: true, force: true });
  });
  return dirijen;
}

test('the catalog is four ids in a stable order, each with human text', () => {
  assert.deepEqual(PERMISSION_MODE_IDS, ['ask', 'accept-edits', 'plan', 'bypass']);
  for (const mode of CANONICAL_PERMISSION_MODES) {
    assert.ok(mode.name.length > 0, `${mode.id} needs a display name`);
    assert.ok(mode.detail && mode.detail.length > 0, `${mode.id} needs detail for a UI`);
  }
});

test('declaring no modes offers none, rather than inventing them', () => {
  // `[]` is honest "unknown": guessing the canonical four would promise a caller
  // that a mode works when the harness never had it.
  assert.deepEqual(permissionModesFrom(undefined), []);
  assert.deepEqual(permissionModesFrom({}), []);
});

test('derivation is canonical order, not declaration order', () => {
  const modes = permissionModesFrom({ bypass: 'yolo', ask: 'default' });
  assert.deepEqual(
    modes.map((m) => m.id),
    ['ask', 'bypass'],
  );
  assert.equal(modes[0]?.name, 'Ask', 'canonical modes keep their human names');
});

test('a mode we never anticipated is kept, named honestly by its id', () => {
  // Dropping it would hide a real capability; inventing a pretty name would lie.
  const modes = permissionModesFrom({
    ask: 'default',
    'read-only': '--read-only',
    'zz-audit': '--audit',
  });
  assert.deepEqual(
    modes.map((m) => m.id),
    ['ask', 'read-only', 'zz-audit'],
  );
  assert.equal(modes[1]?.name, 'read-only');
});

test('a third-party spec gets modes with no per-adapter code', async (t) => {
  const spec: AdapterSpec = {
    ...fakeSpec({ id: 'modes-fake' }),
    permissions: { flag: '--mode', modes: { ask: 'default', bypass: 'yolo' } },
  };
  const dirijen = await boot(t, [spec]);

  const info = (await dirijen.adapters.list()).find((a) => a.id === 'modes-fake');
  assert.ok(info);
  assert.deepEqual(
    info.permissions.modes.map((m) => m.id),
    ['ask', 'bypass'],
  );
  assert.equal(info.source, 'user');
});

test('list() and get() agree, because one mapper builds both', async (t) => {
  const spec: AdapterSpec = {
    ...fakeSpec({ id: 'modes-fake' }),
    permissions: { flag: '--mode', modes: { ask: 'default', bypass: 'yolo' } },
  };
  const dirijen = await boot(t, [spec]);

  const listed = (await dirijen.adapters.list()).find((a) => a.id === 'modes-fake');
  const probed = await dirijen.adapters.get('modes-fake');
  assert.ok(listed);

  assert.equal(listed.probe, null, 'list() never spawns');
  assert.notEqual(probed.probe, null, 'get() probes');
  // Everything that is not the probe must be identical — that is the whole point
  // of one mapper: the two views cannot drift.
  const { probe: _a, ...listedRest } = listed;
  const { probe: _b, ...probedRest } = probed;
  assert.deepEqual(probedRest, listedRest);
});
