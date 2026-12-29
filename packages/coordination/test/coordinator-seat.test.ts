/**
 * Coordinator seat (plan F-08, DEC-01 and DEC-03): a run outlives the chat that
 * coordinates it, and only a person can bind it to a new chat.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CoordError } from '../src/index.ts';
import { until, type World, withWorld } from './world.ts';

async function newSession(w: World): Promise<string> {
  return (await w.dirijen.sessions.create({ adapterId: 'fake', model: 'ok', cwd: w.dir, onNoAnswer: 'deny' }))
    .id;
}

test('F-08 a deleted coordinator session detaches the seat and the run keeps going', async () => {
  await withWorld({}, async (w) => {
    const { session, coord } = await w.origin();
    const child = await w.spawn('hold', { rootId: coord.rootId, parentId: coord.id });
    await until('child running', () => w.promptsFor('hold').length === 1);
    await w.dirijen.sessions.delete(session.id);
    await until('seat detached', async () => (await w.get(coord.id)).sessionId === null);

    assert.equal((await w.service.runs.get(coord.rootId))?.state, 'active');
    assert.equal((await w.get(child.id)).state, 'running');
    const events = await w.service.journal.read({ rootId: coord.rootId, types: ['coordinator.detached'] });
    assert.equal(events.events.length, 1);
    w.release();
  });
});

test('F-08 adopting into a new session delivers the reports held while the seat was empty', async () => {
  await withWorld({}, async (w) => {
    const { session, coord } = await w.origin();
    const staleToken = (await w.service.sessionActorLease(session.id, { allowWorkingSession: true })).token;
    const child = await w.spawn('hold', { rootId: coord.rootId, parentId: coord.id });
    await until('child running', () => w.promptsFor('hold').length === 1);
    await w.dirijen.sessions.delete(session.id);
    await until('seat detached', async () => (await w.get(coord.id)).sessionId === null);
    w.release();
    await until('child finished while detached', async () => (await w.get(child.id)).state === 'completed');
    const heldBefore = w.promptsFor('ok').length;

    const next = await newSession(w);
    const adopted = await w.service.participants.adopt({
      rootId: coord.id,
      sessionId: next,
      actor: 'person',
    });

    assert.equal(adopted.sessionId, next);
    assert.equal((await w.service.runs.get(coord.rootId))?.originSessionId, next);
    assert.equal(await w.service.authority.verify(staleToken), null, 'the old lease is rotated out');
    const lease = await w.service.sessionActorLease(next, { allowWorkingSession: true });
    assert.equal((await w.service.authority.verify(lease.token))?.kind, 'coordinator');
    await until('held report reaches the new occupant', () =>
      w
        .promptsFor('ok')
        .slice(heldBefore)
        .some((p) => p.text.includes('coordination_wakeup')),
    );
  });
});

test('adopt refuses an occupied seat, a session in another run, and a closed run', async () => {
  await withWorld({}, async (w) => {
    const { coord } = await w.origin();
    const spare = await newSession(w);
    await assert.rejects(
      w.service.participants.adopt({ rootId: coord.id, sessionId: spare }),
      (error: unknown) => error instanceof CoordError && /still coordinated/.test(error.message),
    );

    const other = await w.service.ensureOriginRun({ sessionId: await newSession(w), cwd: w.dir });
    w.service.store.putParticipant({ ...(await w.get(coord.id)), sessionId: null });
    await assert.rejects(
      w.service.participants.adopt({ rootId: coord.id, sessionId: other.sessionId as string }),
      (error: unknown) => error instanceof CoordError && error.code === 'TARGET_IN_OTHER_RUN',
    );

    await w.service.runs.close(coord.rootId);
    await assert.rejects(
      w.service.participants.adopt({ rootId: coord.id, sessionId: spare }),
      (error: unknown) => error instanceof CoordError && /only an active run/.test(error.message),
    );
  });
});

test('adopt is a host API: no broker method or agent tool can reach it', async () => {
  await withWorld({}, async (w) => {
    for (const name of ['participants.adopt', 'runs.adopt', 'coord.adopt', 'participants.rebind']) {
      assert.equal(w.service.methods.get(name), undefined, `${name} must not be a broker method`);
    }
  });
});
