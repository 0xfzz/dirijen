/**
 * `CoordinationPort`: one workflow, written only against the port, runs the same
 * in process and over the broker, and `join` cannot miss a settlement.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  type CoordClient,
  CoordError,
  type CoordinationPort,
  createBrokerCoordination,
  createInProcessCoordination,
  dispatchCoordRequest,
  type ParticipantId,
} from '../src/index.ts';
import { sleep, until, type World, withWorld } from './world.ts';

/** A workflow that knows nothing about how it is hosted. */
async function twoChildWorkflow(port: CoordinationPort, cwd: string, rootId: ParticipantId) {
  const spawnChild = () =>
    port.spawn({
      profileId: 'ok',
      cwd,
      role: 'worker',
      brief: 'go',
      rootId,
      parentId: rootId,
    });
  const [first, second] = [await spawnChild(), await spawnChild()];
  const settled = await port.join([first.id, second.id], { rootId, timeoutMs: 8_000 });
  await port.state.put(
    rootId,
    'workflow:result',
    settled.map((p) => p.state),
  );
  return settled.map((p) => p.state);
}

/** A broker client that dispatches through the real authority and method table, without a socket. */
function dispatchClient(w: World, token: string): CoordClient {
  return {
    async call<T>(method: string, params: Record<string, unknown> = {}): Promise<T> {
      const frame = await dispatchCoordRequest(
        w.service,
        { id: `req_${method}`, auth: token, method, params },
        () => Date.now(),
      );
      if (frame.kind === 'ok') return frame.result as T;
      throw new CoordError(
        frame.kind === 'err' ? frame.code : 'INVALID_STATE',
        frame.kind === 'err' ? frame.message : 'unexpected frame',
      );
    },
  };
}

test('a workflow written against the port completes in process', async () => {
  await withWorld({}, async (w) => {
    const { coord } = await w.origin();
    const states = await twoChildWorkflow(createInProcessCoordination(w.service), w.dir, coord.rootId);
    assert.deepEqual(states, ['completed', 'completed']);
    assert.deepEqual((await w.service.state.get(coord.rootId, 'workflow:result'))?.value, states);
  });
});

test('the same workflow completes over the broker with a coordinator lease', async () => {
  await withWorld({}, async (w) => {
    const { session, coord } = await w.origin();
    const lease = await w.service.sessionActorLease(session.id, { allowWorkingSession: true });
    const port = createBrokerCoordination(dispatchClient(w, lease.token));
    const states = await twoChildWorkflow(port, w.dir, coord.rootId);
    assert.deepEqual(states, ['completed', 'completed']);
    assert.deepEqual((await port.state.get(coord.rootId, 'workflow:result'))?.value, states);
  });
});

test('join returns a settlement that happened before the call', async () => {
  await withWorld({}, async (w) => {
    const { coord } = await w.origin();
    const port = createInProcessCoordination(w.service);
    const child = await w.spawn('ok', { rootId: coord.rootId, parentId: coord.id });
    await until('child completed', async () => (await w.get(child.id)).state === 'completed');
    // Push the settlement far behind the journal head a fresh waiter would sample.
    for (let i = 0; i < 20; i += 1)
      await w.service.journal.append({ type: 'state.updated', rootId: coord.rootId });
    const [joined] = await port.join([child.id], { timeoutMs: 500 });
    assert.equal(joined?.state, 'completed');
  });
});

test('join in any mode returns as soon as one participant has settled, and times out otherwise', async () => {
  await withWorld({}, async (w) => {
    const { coord } = await w.origin();
    const port = createInProcessCoordination(w.service);
    const quick = await w.spawn('ok', { rootId: coord.rootId, parentId: coord.id });
    const stuck = await w.spawn('hold', { rootId: coord.rootId, parentId: coord.id });
    const joined = await port.join([quick.id, stuck.id], { mode: 'any', timeoutMs: 4_000 });
    assert.ok(joined.some((p) => p.id === quick.id && p.state === 'completed'));
    await assert.rejects(port.join([stuck.id], { timeoutMs: 150 }), /timed out/);
    w.release();
  });
});

test('join reports an unknown participant instead of waiting forever', async () => {
  await withWorld({}, async (w) => {
    const port = createInProcessCoordination(w.service);
    await assert.rejects(port.join(['p_missing' as ParticipantId], { timeoutMs: 100 }), (error: unknown) => {
      return error instanceof CoordError && error.code === 'PARTICIPANT_NOT_FOUND';
    });
  });
});

test('the broker adapter refuses a host with an incompatible port version', async () => {
  const port = createBrokerCoordination({
    async call<T>(): Promise<T> {
      return { portVersion: 99, methods: [] } as T;
    },
  });
  await assert.rejects(port.spawn({ cwd: '/workspace', role: 'worker', brief: 'x' }), /port version 99/);
  await sleep(0);
});
