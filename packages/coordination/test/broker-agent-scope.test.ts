/**
 * What an agent's lease can reach through the broker: a run it created, a peer
 * named by id, and only its own run when it reads without naming one.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  ALL_COORD_SCOPES,
  type CoordEvent,
  type CoordMessage,
  type CoordRun,
  type Participant,
} from '../src/index.ts';
import { type World, withWorld } from './world.ts';

const spawnParams = (w: World, extra: Record<string, unknown> = {}) => ({
  cwd: w.dir,
  role: 'worker',
  brief: 'go',
  profileId: 'ok',
  ...extra,
});

/** Status as the person's host token sees it. */
async function personStatus(w: World): Promise<Participant[]> {
  const { coord } = await w.origin();
  const lease = await w.service.authority.issue({
    subjectId: coord.id,
    kind: 'coordinator',
    rootId: coord.rootId,
    depth: 0,
    scopes: ALL_COORD_SCOPES,
  });
  const claims = await w.service.authority.verify(lease.token);
  assert.ok(claims);
  const def = w.service.methods.get('coord.status');
  assert.ok(def);
  const status = await def.handle({}, claims, { service: w.service, now: Date.now });
  return (status as { participants: Participant[] }).participants;
}

test('B-02 a coordinator spawns into a run it just created, under that run', async () => {
  await withWorld({}, async (w) => {
    const { session } = await w.origin();
    const run = (await w.call(session.id, 'runs.create', { cwd: w.dir })) as CoordRun;
    const child = (await w.call(
      session.id,
      'participants.spawn',
      spawnParams(w, { rootId: run.id }),
    )) as Participant;
    assert.equal(child.rootId, run.id);
    assert.equal(child.parentId, run.id);
  });
});

test('B-03 send accepts a participant id', async () => {
  await withWorld({}, async (w) => {
    const { session } = await w.origin();
    const child = (await w.call(session.id, 'participants.spawn', spawnParams(w))) as Participant;
    const sent = (await w.call(session.id, 'messages.send', { to: child.id, body: 'hi' })) as CoordMessage;
    assert.equal(sent.to, child.address);
  });
});

test('B-04 an agent reads only its own run; a person still reads every run', async () => {
  await withWorld({}, async (w) => {
    const mine = await w.origin();
    const other = await w.origin();
    assert.notEqual(mine.coord.rootId, other.coord.rootId);
    const stranger = await w.spawn('ok', { rootId: other.coord.rootId, parentId: other.coord.id });

    const status = (await w.call(mine.session.id, 'coord.status', {})) as { participants: Participant[] };
    assert.deepEqual([...new Set(status.participants.map((p) => p.rootId))], [mine.coord.rootId]);
    for (const method of ['events.read', 'wait']) {
      const read = (await w.call(mine.session.id, method, { timeoutMs: 100 })) as { events: CoordEvent[] };
      assert.deepEqual(
        read.events.filter((event) => event.rootId !== mine.coord.rootId),
        [],
        method,
      );
    }
    // Naming a participant of another run still follows it there.
    const followed = (await w.call(mine.session.id, 'wait', {
      subjectId: stranger.id,
      types: ['participant.settled'],
      timeoutMs: 2000,
    })) as { events: CoordEvent[] };
    assert.equal(followed.events.at(-1)?.subjectId, stranger.id);

    assert.ok((await personStatus(w)).some((p) => p.id === stranger.id));
  });
});
