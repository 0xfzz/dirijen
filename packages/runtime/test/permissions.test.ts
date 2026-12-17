/**
 * Permission modes — the canonical protocol vocabulary, exposed through interface B.
 */

import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { test } from 'node:test';
import { type Dirijen, PERMISSION_MODE_IDS } from '@dirijen/protocol';
import type { AgentAdapter } from '@dirijen/protocol/adapter';
import { createDirijen } from '@dirijen/runtime';
import { fakeAdapter } from './helpers.ts';

async function boot(t: TestContext, adapters: AgentAdapter[] = []): Promise<Dirijen> {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-modes-'));
  const dirijen = await createDirijen({ stateDir: dir, adapters });
  t.after(async () => {
    await dirijen.close();
    await rm(dir, { recursive: true, force: true });
  });
  return dirijen;
}

test('the catalog is four canonical ids in a stable order', () => {
  assert.deepEqual(PERMISSION_MODE_IDS, ['ask', 'accept-edits', 'plan', 'bypass']);
});

test('adapter.permissionModes() flows into adapters.list() and adapters.get()', async (t) => {
  const adapter = fakeAdapter({
    id: 'modes-fake',
    modes: true,
    permissionModes: [{ id: 'ask' }, { id: 'bypass' }],
  });
  const dirijen = await boot(t, [adapter]);

  const listed = (await dirijen.adapters.list()).find((a) => a.id === 'modes-fake');
  const probed = await dirijen.adapters.get('modes-fake');
  assert.ok(listed);
  assert.deepEqual(
    listed.permissions.modes.map((m) => m.id),
    ['ask', 'bypass'],
  );
  assert.equal(listed.probe, null, 'list() never spawns');
  assert.notEqual(probed.probe, null, 'get() probes');

  const { probe: _a, ...listedRest } = listed;
  const { probe: _b, ...probedRest } = probed;
  assert.deepEqual(probedRest, listedRest);
});

test('bypass permission mode auto-approves permission requests without blocking', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-bypass-'));
  const adapter = fakeAdapter({
    id: 'bypass-fake',
    perm: true,
    modes: true,
    permissionModes: [{ id: 'ask' }, { id: 'bypass' }],
  });
  const dirijen = await createDirijen({ stateDir: dir, interactive: true, adapters: [adapter] });
  t.after(async () => {
    await dirijen.close();
    await rm(dir, { recursive: true, force: true });
  });

  const session = await dirijen.sessions.create({
    adapterId: 'bypass-fake',
    cwd: dir,
    permissionMode: 'bypass',
  });
  const turn = await dirijen.sessions.prompt(session.id, 'run command');
  assert.equal(turn.stopReason, 'end_turn');
  assert.deepEqual(await dirijen.attention.list({ sessionId: session.id }), []);
});
