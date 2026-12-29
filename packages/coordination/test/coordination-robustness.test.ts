import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  CoordError,
  ensureCoordinatorParticipant,
  newParticipantId,
  type Participant,
  participantAddress,
  type WorkspaceLease,
  type WorkspacePort,
} from '../src/index.ts';
import { until, withWorld } from './world.ts';

function retainedWorkspace(discarded: string[]): WorkspacePort {
  return {
    async create(input): Promise<WorkspaceLease> {
      return {
        id: 'wsl_robustness' as WorkspaceLease['id'],
        participantId: input.participantId,
        rootCwd: '/workspace',
        worktreePath: '/workspace/worktrees/child',
        branch: 'coord/child',
        baseCommit: '0000000000000000000000000000000000000000',
        createdAt: 0,
        integratedAt: null,
      };
    },
    async diff() {
      return { stat: '', patch: '', untracked: [] };
    },
    async integrate() {
      return { status: 'integrated' };
    },
    async discard(lease) {
      discarded.push(lease.id);
    },
  };
}

for (const scenario of ['afterSpawn', 'spawn-journal', 'first-message-journal'] as const) {
  test(`R19A ${scenario} failure retains artifacts and records a terminal failed spawn`, async () => {
    const discarded: string[] = [];
    await withWorld(
      {
        hooks: {
          afterSpawn: async () => {
            if (scenario === 'afterSpawn') throw new Error('synthetic afterSpawn failure');
          },
        },
        service: { workspace: retainedWorkspace(discarded) },
      },
      async (world) => {
        if (scenario !== 'afterSpawn') {
          const append = world.service.journal.append.bind(world.service.journal);
          world.service.journal.append = async (input) => {
            const shouldFail =
              (scenario === 'spawn-journal' && input.type === 'participant.spawned') ||
              (scenario === 'first-message-journal' && input.type === 'participant.prompted');
            if (shouldFail) throw new Error(`synthetic ${scenario} failure`);
            return append(input);
          };
        }

        await assert.rejects(
          world.spawn(scenario === 'first-message-journal' ? 'hold' : 'ok', {
            brief: 'retain this failed spawn',
            deferPrompt: scenario !== 'first-message-journal',
            workspaceMode: 'isolated',
            idempotencyKey: `spawn-${scenario}`,
          }),
          new RegExp(`synthetic ${scenario === 'afterSpawn' ? 'afterSpawn' : scenario} failure`),
        );

        const failed = (await world.service.participants.list()).find(
          (participant) => participant.meta === undefined && participant.state === 'failed',
        );
        assert.ok(failed, 'the persisted participant is terminal rather than a running orphan');
        assert.match(failed.error ?? '', /synthetic .* failure/);
        const retainedSessionId = failed.sessionId;
        assert.ok(retainedSessionId !== null);
        await until('failed spawn stops its retained session', async () => {
          const session = await world.dirijen.sessions.get(retainedSessionId);
          return session.state !== 'starting' && session.state !== 'working';
        });
        const retainedSession = await world.dirijen.sessions.get(retainedSessionId);
        assert.equal(retainedSession.id, failed.sessionId, 'the receipt does not name a deleted session');
        assert.notEqual(retainedSession.state, 'starting');
        assert.notEqual(retainedSession.state, 'working');
        assert.equal(
          world.service.launchOverrideForSession(retainedSessionId)?.env['DIRIJEN_AGENT_TOKEN'],
          undefined,
        );
        assert.equal(failed.workspace?.worktreePath, '/workspace/worktrees/child');
        assert.deepEqual(discarded, [], 'post-commit failure must not discard persisted work');

        const retry = await world.spawn('ok', {
          rootId: failed.rootId,
          ...(failed.parentId !== null ? { parentId: failed.parentId } : {}),
          brief: 'a conflicting retry must not overwrite the failed record',
          deferPrompt: true,
          idempotencyKey: `spawn-${scenario}`,
        });
        assert.equal(retry.id, failed.id);
        assert.equal(retry.state, 'failed');
        assert.equal(await world.service.store.getQueuedBrief(failed.id), null);
      },
    );
  });
}

function seedActiveParticipant(
  service: Parameters<typeof ensureCoordinatorParticipant>[0],
  parent: Participant,
): Participant {
  const id = newParticipantId();
  const participant: Participant = {
    id,
    address: participantAddress(id),
    rootId: parent.rootId,
    parentId: parent.id,
    depth: 1,
    role: 'worker',
    sessionId: null,
    adapterId: null,
    model: null,
    cwd: '/workspace',
    state: 'waiting',
    turnCount: 0,
    createdAt: 0,
    updatedAt: 0,
  };
  service.store.putParticipant(participant);
  return participant;
}

test('R20B idempotent sends require the same canonical payload and tolerate unknown values safely', async () => {
  await withWorld({}, async (world) => {
    const root = ensureCoordinatorParticipant(world.service, { cwd: '/workspace' });
    const recipient = seedActiveParticipant(world.service, root);
    const base = {
      from: root.address,
      to: recipient.address,
      rootId: root.rootId,
      kind: 'instruction' as const,
      body: 'same payload',
      idempotencyKey: 'message-fingerprint',
      meta: { nested: { b: [1, true, null], a: 'value' } },
    };
    const first = await world.service.mailbox.send(base);
    const equivalent = await world.service.mailbox.send({
      ...base,
      options: [],
      meta: { nested: { a: 'value', b: [1, true, null] } },
    });
    assert.equal(equivalent.id, first.id);

    for (const input of [
      { ...base, body: 'different payload' },
      { ...base, meta: { nested: { a: 'value', b: [1, true, null] }, extra: 'changed' } },
    ]) {
      await assert.rejects(
        world.service.mailbox.send(input),
        (error: unknown) => error instanceof CoordError && error.code === 'INVALID_STATE',
      );
    }
    assert.equal((await world.service.store.listMessages({ rootId: root.rootId })).length, 1);

    const cyclic: { self?: unknown } = {};
    cyclic.self = cyclic;
    await assert.rejects(
      world.service.mailbox.send({ ...base, idempotencyKey: 'cyclic-key', meta: { cyclic } }),
      (error: unknown) => error instanceof CoordError && error.code === 'INVALID_STATE',
    );
    assert.equal((await world.service.store.listMessages({ rootId: root.rootId })).length, 1);
  });
});

test('R20C ack only settles eligible messages for the active addressed recipient', async () => {
  await withWorld({}, async (world) => {
    const root = ensureCoordinatorParticipant(world.service, { cwd: '/workspace' });
    const recipient = seedActiveParticipant(world.service, root);
    const other = seedActiveParticipant(world.service, root);
    const makeMessage = async (to: Participant['address'], body: string, idempotencyKey: string) => {
      const message = await world.service.mailbox.send({
        from: root.address,
        to,
        rootId: root.rootId,
        kind: 'notice',
        body,
        idempotencyKey,
      });
      world.service.store.setMessageDelivery(message.id, { state: 'sending' });
      return message;
    };
    const own = await makeMessage(recipient.address, 'own message', 'ack-own');
    const foreign = await makeMessage(other.address, 'foreign message', 'ack-foreign');

    const changed = await world.service.mailbox.ack([own.id, foreign.id], recipient.address);
    assert.equal(changed, 1);
    assert.equal((await world.service.mailbox.get(own.id))?.deliveryState, 'delivered');
    assert.equal((await world.service.mailbox.get(foreign.id))?.deliveryState, 'sending');

    const terminal: Participant = { ...other, state: 'failed' };
    world.service.store.putParticipant(terminal);
    const terminalChanged = await world.service.mailbox.ack([foreign.id], other.address);
    assert.equal(terminalChanged, 0);
    assert.equal((await world.service.mailbox.get(foreign.id))?.deliveryState, 'sending');
  });
});

test('R20C inbox marks only the active inbox owner delivered', async () => {
  await withWorld({}, async (world) => {
    const root = ensureCoordinatorParticipant(world.service, { cwd: '/workspace' });
    const recipient = seedActiveParticipant(world.service, root);
    const other = seedActiveParticipant(world.service, root);
    for (const [to, body] of [
      [recipient.address, 'recipient message'],
      [other.address, 'other message'],
    ] as const) {
      const sent = await world.service.mailbox.send({
        from: root.address,
        to,
        rootId: root.rootId,
        kind: 'notice',
        body,
      });
      world.service.store.setMessageDelivery(sent.id, { state: 'sending' });
    }
    await world.service.mailbox.inbox({ to: recipient.address, rootId: root.id, markDelivered: true });
    const stored = await world.service.store.listMessages({ rootId: root.id, kind: ['notice'] });
    assert.equal(stored.find((message) => message.to === recipient.address)?.deliveryState, 'delivered');
    assert.equal(stored.find((message) => message.to === other.address)?.deliveryState, 'sending');
  });
});
