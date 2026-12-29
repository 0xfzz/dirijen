/**
 * Plugin coordination drive (plan T-15): a plugin with `coordination:drive` can run
 * a two-child workflow through the host with no core edit, and one without it cannot.
 */

import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { coordDbPath, createCoordService } from '@dirijen/coordination';
import type { AgentEvent } from '@dirijen/protocol';
import { defineAdapter } from '@dirijen/protocol/adapter';
import { createDirijen } from '@dirijen/runtime';
import type { PluginCapability } from '@dirijen/web-sdk';
import { createCoordinationAdapter } from '../src/server/client-state/coordination.ts';
import { gateCoordinationDrive } from '../src/server/plugins/coordination-drive-gate.ts';

const adapter = defineAdapter({
  id: 'drive-fake',
  name: 'Drive Fake',
  tier: 'T1',
  probe: async () => ({ installed: true, binary: 'drive-fake', version: '1', auth: { state: 'unknown' } }),
  capabilities: { streaming: true, resume: true },
  attention: { structured: false },
  onNoAnswer: 'deny',
  auth: { allowed: ['none'], orchestratorConsumerOAuth: 'allowed', requiresUnmodifiedBinary: false },
  models: async () => [{ id: 'm', name: 'M' }],
  async *run(): AsyncIterable<AgentEvent> {
    yield { type: 'turn.completed', stopReason: 'end_turn' };
  },
  async openSession() {
    return {
      nativeId: 'native_drive',
      async *send(): AsyncIterable<AgentEvent> {
        yield { type: 'text.delta', text: 'child done' };
        yield { type: 'turn.completed', stopReason: 'end_turn' };
      },
      async close() {},
    };
  },
});

async function withDriveHost(
  granted: readonly PluginCapability[],
  body: (drive: ReturnType<typeof gateCoordinationDrive>, cwd: string) => Promise<void>,
): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), 'dirijen-drive-'));
  const stateDir = join(dir, 'state');
  const dirijen = await createDirijen({ stateDir, adapters: [adapter] });
  const service = createCoordService({ path: coordDbPath(stateDir), dirijen, stateDir, settleDelayMs: 20 });
  await service.catalog.upsert({
    id: 'drive-profile',
    title: 'Drive profile',
    adapterId: 'drive-fake',
    model: 'm',
    costTier: 'standard',
    capabilities: ['implement'],
    goodFor: 'tests',
    priority: 1,
    enabled: true,
  });
  const adapterFacade = createCoordinationAdapter();
  adapterFacade.setService(service);
  const drive = gateCoordinationDrive(adapterFacade.drive, (capability, action) => {
    if (!granted.includes(capability)) throw new Error(`capability '${capability}' denied: ${action}`);
  });
  try {
    await body(drive, dir);
  } finally {
    await service.close();
    await dirijen.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

test('a plugin with coordination:drive runs a two-child workflow with no core edit', async () => {
  await withDriveHost(['coordination:drive'], async (drive, cwd) => {
    const run = await drive.openRun({ cwd, title: 'plugin workflow' });
    const spawnChild = (name: string) =>
      drive.spawn({ rootId: run.id, profileId: 'drive-profile', cwd, role: 'worker', brief: 'go', name });
    const [first, second] = [await spawnChild('one'), await spawnChild('two')];
    const settled = await drive.join(run.id, [first.id, second.id], { timeoutMs: 8_000 });
    assert.deepEqual(
      settled.map((p) => p.state),
      ['completed', 'completed'],
    );
    await drive.putState(run.id, 'plugin:result', 'ok');
    assert.equal((await drive.getState(run.id, 'plugin:result'))?.value, 'ok');
    const closed = await drive.closeRun(run.id);
    assert.equal(closed.state, 'completed');
  });
});

test('a plugin cannot choose a model: spawn needs a catalog profile the coordinator may use', async () => {
  await withDriveHost(['coordination:drive'], async (drive, cwd) => {
    const run = await drive.openRun({ cwd });
    await assert.rejects(
      drive.spawn({ rootId: run.id, profileId: 'does-not-exist', cwd, role: 'worker', brief: 'go' }),
    );
  });
});

test('without coordination:drive every call is refused', async () => {
  await withDriveHost([], async (drive, cwd) => {
    await assert.rejects(drive.openRun({ cwd }), /coordination:drive/);
    await assert.rejects(drive.getState('p_x', 'k'), /coordination:drive/);
  });
});
