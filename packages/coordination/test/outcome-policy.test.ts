/**
 * Outcome regressions (plan findings F-09 to F-14): which turn endings fail a
 * participant, and what the coordinator seat does when its own turn errors.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sleep, until, withWorld } from './world.ts';

test('F-09 a coordinator turn error keeps the seat and leaves healthy children running', async () => {
  await withWorld({}, async (w) => {
    const { coord } = await w.origin();
    await w.service.watch.watch(coord.id);
    const child = await w.spawn('hold', { rootId: coord.rootId, parentId: coord.id });
    await until('child running', () => w.promptsFor('hold').length === 1);
    await w.service.watch.markFailed(coord.id, 'turn error');
    assert.notEqual((await w.get(coord.id)).state, 'failed');
    assert.equal((await w.get(child.id)).state, 'running');
    assert.equal((await w.service.runs.get(coord.rootId))?.state, 'active');
    w.release();
  });
});

test('F-10 a non-fatal error event does not fail the child', async () => {
  await withWorld({}, async (w) => {
    const { coord } = await w.origin();
    const child = await w.spawn('soft', { rootId: coord.rootId, parentId: coord.id });
    await until('child settled', async () => (await w.get(child.id)).state !== 'running');
    const settled = await w.get(child.id);
    assert.equal(settled.state, 'completed');
    assert.equal(settled.report?.outcome, 'succeeded');
  });
});

test('F-11 steer on a harness that cannot steer falls back to queue', async () => {
  await withWorld({}, async (w) => {
    const { coord } = await w.origin();
    const child = await w.spawn('slow', { rootId: coord.rootId, parentId: coord.id });
    await until('child running', () => w.promptsFor('slow').length === 1);
    await w.service.participants.prompt(child.id, 'nudge', { onBusy: 'steer' });
    await sleep(100);
    assert.notEqual((await w.get(child.id)).state, 'failed');
    await until('nudge delivered after the turn', () =>
      w.promptsFor('slow').some((p) => p.text.includes('nudge')),
    );
  });
});

for (const model of ['cut', 'refuse'] as const) {
  test(`F-12 a ${model} turn is failed and keeps the partial output`, async () => {
    await withWorld({}, async (w) => {
      const { coord } = await w.origin();
      const child = await w.spawn(model, { rootId: coord.rootId, parentId: coord.id });
      await until('child settled', async () => (await w.get(child.id)).state !== 'running');
      const settled = await w.get(child.id);
      assert.equal(settled.state, 'failed');
      assert.equal(settled.report?.outcome, 'failed');
      assert.match(settled.report?.summary ?? '', /done/);
    });
  });
}

test('F-13 the automatic report keeps the end of a long answer', async () => {
  await withWorld({}, async (w) => {
    const { coord } = await w.origin();
    const child = await w.spawn('long', { rootId: coord.rootId, parentId: coord.id });
    await until('child settled', async () => (await w.get(child.id)).state === 'completed');
    const summary = (await w.get(child.id)).report?.summary ?? '';
    assert.ok(summary.includes('FINAL-ANSWER'));
    assert.ok(summary.length <= 2000);
  });
});

test('F-14 a failed coordinator no longer gets a spawn-capable session lease', async () => {
  await withWorld({}, async (w) => {
    const { session, coord } = await w.origin();
    await w.service.watch.recordReport({ participantId: coord.id, outcome: 'failed', summary: 'gave up' });
    await assert.rejects(w.service.sessionActorLease(session.id, { allowWorkingSession: true }));
  });
});
