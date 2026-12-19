import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { AgentEvent, SessionLaunch } from '@dirijen/protocol';
import { defineAdapter } from '@dirijen/protocol/adapter';
import { createDirijen } from '@dirijen/runtime';
import { CoordError, coordDbPath, createCoordService } from '../src/index.ts';

function makeAdapter(opts: { launches?: SessionLaunch[] }) {
  return defineAdapter({
    id: 'synth-origin',
    name: 'Synthetic Origin',
    tier: 'T1',
    probe: async () => ({
      installed: true,
      binary: 'synth-origin',
      version: '1.0.0',
      auth: { state: 'unknown' },
    }),
    capabilities: { streaming: true, resume: true },
    attention: { structured: false },
    onNoAnswer: 'deny',
    auth: {
      allowed: ['none'],
      orchestratorConsumerOAuth: 'allowed',
      requiresUnmodifiedBinary: false,
    },
    models: async () => [{ id: 'm-origin', name: 'Origin Model' }],
    async *run(): AsyncIterable<AgentEvent> {
      yield { type: 'turn.completed', stopReason: 'end_turn' };
    },
    async openSession(launch) {
      opts.launches?.push(launch);
      return {
        nativeId: `nat_${opts.launches?.length ?? 1}`,
        async *send(): AsyncIterable<AgentEvent> {
          yield { type: 'text.delta', text: 'ok' };
          yield { type: 'turn.completed', stopReason: 'end_turn' };
        },
        async close() {},
      };
    },
  });
}

test('ensureOriginRun gives each web origin session its own root and env launch override', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dirijen-origin-'));
  const stateDir = join(dir, 'state');
  const launches: SessionLaunch[] = [];
  let serviceRef: ReturnType<typeof createCoordService> | null = null;
  const dirijen = await createDirijen({
    stateDir,
    adapters: [makeAdapter({ launches })],
    launchOverrides: (sessionId) => serviceRef?.launchOverrideForSession(sessionId),
  });
  const service = createCoordService({ path: coordDbPath(stateDir), dirijen, stateDir });
  serviceRef = service;
  try {
    const s1 = await dirijen.sessions.create({ adapterId: 'synth-origin', cwd: dir, onNoAnswer: 'deny' });
    const s2 = await dirijen.sessions.create({ adapterId: 'synth-origin', cwd: dir, onNoAnswer: 'deny' });

    // Open an idle handle before coordination env exists; ensureOriginRun must
    // recycle it so the next turn opens with DIRIJEN_AGENT_* env.
    await dirijen.sessions.prompt(s1.id, 'ordinary turn');
    assert.equal(launches.length, 1);
    assert.equal(launches[0]?.env?.['DIRIJEN_AGENT_ID'], undefined);

    const origin1 = await service.ensureOriginRun({ sessionId: s1.id, cwd: dir });
    const origin2 = await service.ensureOriginRun({ sessionId: s2.id, cwd: dir });
    assert.equal(origin1.role, 'coordinator');
    assert.equal(origin1.sessionId, s1.id);
    assert.equal(origin1.parentId, null);
    assert.equal(origin1.rootId, origin1.id);
    assert.notEqual(origin1.rootId, origin2.rootId, 'two web origins in the same cwd get isolated roots');

    await dirijen.sessions.prompt(s1.id, 'coordinator turn');
    assert.equal(launches.length, 2);
    assert.equal(launches[1]?.env?.['DIRIJEN_AGENT_ID'], origin1.id);
    assert.equal(launches[1]?.env?.['DIRIJEN_AGENT_ROOT'], origin1.rootId);
    assert.ok(launches[1]?.env?.['DIRIJEN_AGENT_TOKEN']?.startsWith('drj_coord_'));
    assert.ok(service.launchOverrideForSession(s1.id)?.env['DIRIJEN_AGENT_ID'] === origin1.id);

    // Calling ensureOriginRun again is idempotent for the same origin session.
    const again = await service.ensureOriginRun({ sessionId: s1.id, cwd: dir });
    assert.equal(again.id, origin1.id);
  } finally {
    await service.close();
    await dirijen.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('deferred spawn stays waiting at zero turns, starts on prompt, and survives restart reconciliation', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dirijen-defer-'));
  const stateDir = join(dir, 'state');
  let serviceRef: ReturnType<typeof createCoordService> | null = null;
  const dirijen = await createDirijen({
    stateDir,
    adapters: [makeAdapter({})],
    launchOverrides: (sessionId) => serviceRef?.launchOverrideForSession(sessionId),
  });
  const service = createCoordService({ path: coordDbPath(stateDir), dirijen, stateDir });
  serviceRef = service;
  try {
    await service.catalog.upsert({
      id: 'worker',
      title: 'Worker',
      adapterId: 'synth-origin',
      model: 'm-origin',
      costTier: 'standard',
      capabilities: ['implement'],
      goodFor: 'Work',
      priority: 1,
      enabled: true,
    });
    const origin = await service.ensureOriginRun({ sessionId: 'ses_origin', cwd: dir });
    const deferred = await service.participants.spawn({
      profileId: 'worker',
      cwd: dir,
      role: 'Implementer',
      name: 'backend',
      rootId: origin.id,
      parentId: origin.id,
      deferPrompt: true,
    });
    assert.equal(deferred.state, 'waiting');
    assert.equal(deferred.turnCount, 0);
    const spawnedEvent = (
      await service.journal.read({ rootId: origin.id, types: ['participant.spawned'] })
    ).events.find((event) => event.subjectId === deferred.id);
    assert.equal(spawnedEvent?.data['deferred'], true);

    // Cancel a separate deferred participant cleanly.
    const toCancel = await service.participants.spawn({
      profileId: 'worker',
      cwd: dir,
      role: 'Cancelled',
      deferPrompt: true,
    });
    await service.participants.cancel(toCancel.id, 'not needed');
    assert.equal((await service.participants.get(toCancel.id))?.state, 'cancelled');
  } finally {
    await service.close();
    await dirijen.close();
  }

  // Restart: waiting deferred participant must remain healthy.
  const dirijen2 = await createDirijen({ stateDir, adapters: [makeAdapter({})] });
  const service2 = createCoordService({ path: coordDbPath(stateDir), dirijen: dirijen2, stateDir });
  try {
    await service2.reconcileOnBoot();
    const deferred = service2.store.listParticipants().find((p) => p.name === 'backend');
    assert.ok(deferred !== undefined);
    assert.equal(deferred.state, 'waiting');
    assert.equal(deferred.turnCount, 0);
    await service2.participants.prompt(deferred.id, 'Execute the PRD', { onBusy: 'queue' });
    const running = await service2.participants.get(deferred.id);
    assert.equal(running?.turnCount, 1);
    assert.equal(running?.state, 'running');
  } finally {
    await service2.close();
    await dirijen2.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('attach is idempotent in the same root, rejects cross-root targets, and recycles idle env', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dirijen-attach-'));
  const stateDir = join(dir, 'state');
  const launches: SessionLaunch[] = [];
  let serviceRef: ReturnType<typeof createCoordService> | null = null;
  const dirijen = await createDirijen({
    stateDir,
    adapters: [makeAdapter({ launches })],
    launchOverrides: (sessionId) => serviceRef?.launchOverrideForSession(sessionId),
  });
  const service = createCoordService({ path: coordDbPath(stateDir), dirijen, stateDir });
  serviceRef = service;
  try {
    const peer = await dirijen.sessions.create({ adapterId: 'synth-origin', cwd: dir, onNoAnswer: 'deny' });
    await dirijen.sessions.prompt(peer.id, 'normal turn');
    assert.equal(launches[0]?.env?.['DIRIJEN_AGENT_ID'], undefined);

    const originA = await service.ensureOriginRun({ sessionId: 'ses_a', cwd: dir });
    const originB = await service.ensureOriginRun({ sessionId: 'ses_b', cwd: dir });
    const attached = await service.participants.attach({
      sessionId: peer.id,
      cwd: dir,
      role: 'peer',
      name: 'design-review',
      rootId: originA.id,
      parentId: originA.id,
    });
    assert.equal(attached.state, 'waiting');
    const attachedAgain = await service.participants.attach({
      sessionId: peer.id,
      cwd: dir,
      role: 'peer',
      name: 'duplicate-name',
      rootId: originA.id,
    });
    assert.equal(attachedAgain.id, attached.id, 'attach to same root is idempotent');
    assert.equal(
      service.store.listParticipants({ rootId: originA.id }).filter((p) => p.sessionId === peer.id).length,
      1,
    );

    await assert.rejects(
      () =>
        service.participants.attach({
          sessionId: peer.id,
          cwd: dir,
          role: 'peer',
          rootId: originB.id,
        }),
      (error: unknown) => error instanceof CoordError && error.code === 'TARGET_IN_OTHER_RUN',
    );

    // Attach recycled the idle handle; next turn opens with the participant env.
    await dirijen.sessions.prompt(peer.id, 'as attached peer');
    assert.equal(launches.length, 2);
    assert.equal(launches[1]?.env?.['DIRIJEN_AGENT_ID'], attached.id);
    assert.equal(launches[1]?.env?.['DIRIJEN_AGENT_ROOT'], originA.id);
  } finally {
    await service.close();
    await dirijen.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
