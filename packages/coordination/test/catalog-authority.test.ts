import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  ALL_COORD_SCOPES,
  COORDINATOR_DEFAULT_SCOPES,
  createCoordService,
  dispatchCoordRequest,
  ensureCoordinatorParticipant,
  type ParticipantId,
} from '../src/index.ts';

const FILL_CATALOG = /fill the agent catalog/i;

async function dispatch(
  service: ReturnType<typeof createCoordService>,
  token: string,
  method: string,
  params: Record<string, unknown> = {},
) {
  return dispatchCoordRequest(service, { id: `req_${method}`, auth: token, method, params }, () => 1);
}

test('catalog authority: coordinator agent is a catalog consumer, never author or model picker', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dirijen-catalog-authority-'));
  const service = createCoordService({ path: ':memory:', cwd: dir });
  try {
    const coord = ensureCoordinatorParticipant(service, { cwd: dir });
    const agentLease = await service.authority.issue({
      subjectId: coord.id as ParticipantId,
      kind: 'coordinator',
      rootId: coord.rootId as ParticipantId,
    });
    const hostLease = await service.authority.issue({
      subjectId: coord.id as ParticipantId,
      kind: 'coordinator',
      rootId: coord.rootId as ParticipantId,
      scopes: ALL_COORD_SCOPES,
    });
    assert.deepEqual([...agentLease.claims.scopes], [...COORDINATOR_DEFAULT_SCOPES]);
    assert.equal(agentLease.claims.scopes.includes('catalog-write'), false);
    assert.equal(agentLease.claims.caps.allowUncatalogedModels, false);

    // Empty catalog: no spawn, no self-authored profile, no recommendation/discovery.
    const listed = await dispatch(service, agentLease.token, 'catalog.list', { cwd: dir });
    assert.equal(listed.kind, 'ok');
    if (listed.kind === 'ok') assert.deepEqual(listed.result, []);

    for (const [method, params] of [
      ['catalog.set', { id: 'self-made', adapterId: 'a', model: 'expensive', goodFor: 'self' }],
      ['catalog.remove', { id: 'self-made' }],
      ['catalog.recommend', { capabilities: ['implement'] }],
      ['catalog.discover', {}],
      ['participants.spawn', { cwd: dir, role: 'worker', profileId: 'self-made', deferPrompt: true }],
    ] as const) {
      const res = await dispatch(service, agentLease.token, method, params);
      assert.equal(res.kind, 'err', `${method} must fail closed`);
      if (res.kind === 'err') {
        assert.match(res.message, FILL_CATALOG, `${method} nextStep asks user to fill catalog`);
      }
    }

    const blindSpawn = await dispatch(service, agentLease.token, 'participants.spawn', {
      cwd: dir,
      role: 'worker',
      adapterId: 'a',
      model: 'expensive',
      deferPrompt: true,
    });
    assert.equal(blindSpawn.kind, 'err');
    if (blindSpawn.kind === 'err') assert.equal(blindSpawn.code, 'UNAUTHORISED');

    const matchSpawn = await dispatch(service, agentLease.token, 'participants.spawn', {
      cwd: dir,
      role: 'worker',
      match: { capabilities: ['implement'] },
      deferPrompt: true,
    });
    assert.equal(matchSpawn.kind, 'err');
    if (matchSpawn.kind === 'err') assert.equal(matchSpawn.code, 'UNAUTHORISED');

    // Human fills the catalog via host CLI authority.
    const upsert = await dispatch(service, hostLease.token, 'catalog.set', {
      id: 'human-profile',
      adapterId: 'synthetic',
      model: 'standard-model',
      costTier: 'standard',
      capabilities: ['implement'],
      goodFor: 'approved by human',
      scope: 'db',
      cwd: dir,
    });
    assert.equal(upsert.kind, 'ok', JSON.stringify(upsert));

    // Coordinator may spawn only the explicit human-configured profileId.
    const spawn = await dispatch(service, agentLease.token, 'participants.spawn', {
      cwd: dir,
      role: 'worker',
      profileId: 'human-profile',
      deferPrompt: true,
    });
    assert.equal(spawn.kind, 'ok', JSON.stringify(spawn));

    // Even with a ready profile in the catalog, capability/discovered model picks stay blocked.
    const stillBlocked = await dispatch(service, agentLease.token, 'catalog.recommend', {
      capabilities: ['implement'],
    });
    assert.equal(stillBlocked.kind, 'err');
    if (stillBlocked.kind === 'err') assert.match(stillBlocked.message, FILL_CATALOG);
  } finally {
    await service.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
