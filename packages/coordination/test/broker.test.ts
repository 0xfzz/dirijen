import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createCoordClient } from '../src/broker.ts';
import { startCoordHost } from '../src/host.ts';
import { newParticipantId, participantAddress } from '../src/ids.ts';
import { type CoordService, coordDbPath, createCoordService } from '../src/service.ts';
import {
  CoordError,
  type CoordMessage,
  type Participant,
  type ParticipantId,
  type WaitResult,
} from '../src/types.ts';

function seedParticipant(service: CoordService, coordinator: Participant, role: string): Participant {
  const id = newParticipantId();
  const ts = Date.now();
  const participant: Participant = {
    id,
    address: participantAddress(id),
    rootId: coordinator.rootId,
    parentId: coordinator.id,
    depth: 1,
    role,
    sessionId: null,
    adapterId: null,
    model: null,
    cwd: '/workspace',
    state: 'running',
    turnCount: 0,
    createdAt: ts,
    updatedAt: ts,
  };
  service.store.putParticipant(participant);
  return participant;
}

async function issueToken(
  service: CoordService,
  coordinator: Participant,
  participant: Participant,
): Promise<string> {
  const issued = await service.authority.issue({
    subjectId: participant.id,
    kind: 'participant',
    rootId: coordinator.rootId,
    parentId: coordinator.id,
    depth: 1,
  });
  return issued.token;
}

test('broker: host files, ask/reply, peer-to-peer, and token rejection across clients', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-coord-broker-'));
  const stateDir = join(dir, 'state');
  const service = createCoordService({ path: coordDbPath(stateDir) });
  const host = await startCoordHost({ service, stateDir, mode: 'daemon', cwd: dir });
  try {
    const descriptorMode = (await stat(host.paths.descriptor)).mode & 0o777;
    const tokenMode = (await stat(host.paths.token)).mode & 0o777;
    assert.equal(descriptorMode, 0o600);
    assert.equal(tokenMode, 0o600);

    const coordinator = createCoordClient({
      endpoint: host.descriptor.endpoint,
      transport: host.descriptor.transport,
      token: host.token,
    });
    const ping = await coordinator.call<{ pong: boolean }>('ping');
    assert.equal(ping.pong, true);

    const child = seedParticipant(service, host.coordinator, 'implementer');
    const peer = seedParticipant(service, host.coordinator, 'reviewer');
    const childClient = createCoordClient({
      endpoint: host.descriptor.endpoint,
      transport: host.descriptor.transport,
      token: await issueToken(service, host.coordinator, child),
    });
    const peerClient = createCoordClient({
      endpoint: host.descriptor.endpoint,
      transport: host.descriptor.transport,
      token: await issueToken(service, host.coordinator, peer),
    });

    const question = await childClient.call<CoordMessage>('messages.send', {
      to: 'parent',
      kind: 'question',
      body: 'Which cursor format?',
      options: ['opaque', 'signed'],
    });
    const waitResult = await coordinator.call<WaitResult>('wait', {
      afterSeq: 0,
      types: ['participant.settled'],
      subjectId: child.id,
      timeoutMs: 1000,
    });
    assert.equal(waitResult.settled, true);
    assert.equal(waitResult.events[0]?.type, 'message.question');
    assert.equal(waitResult.events[0]?.data['messageId'], question.id);

    const answer = await coordinator.call<CoordMessage>('messages.reply', {
      messageId: question.id,
      answer: 'opaque',
      detail: 'Cursors carry only public ids.',
    });
    assert.equal(answer.replyToId, question.id);
    const delivered = await childClient.call<CoordMessage | null>('messages.wait', {
      kind: ['answer'],
      replyToId: question.id,
      timeoutMs: 1000,
    });
    assert.equal(delivered?.answer, 'opaque');
    assert.equal(delivered?.body, 'Cursors carry only public ids.');

    const peerMessage = await childClient.call<CoordMessage>('messages.send', {
      to: peer.address,
      kind: 'instruction',
      body: 'please review the diff',
      threadId: 'review-1',
    });
    const inbox = await peerClient.call<CoordMessage[]>('messages.inbox', {
      threadId: 'review-1',
    });
    assert.equal(inbox.length, 1);
    assert.equal(inbox[0]?.id, peerMessage.id);

    const badClient = createCoordClient({
      endpoint: host.descriptor.endpoint,
      transport: host.descriptor.transport,
      token: 'drj_agent_not-a-valid-token',
    });
    await assert.rejects(
      () => badClient.call('ping'),
      (error: unknown) => error instanceof CoordError && error.code === 'UNAUTHORISED',
    );
  } finally {
    await host.close();
    await service.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('broker: participants cannot address another root or inspect another inbox', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-coord-broker-'));
  const stateDir = join(dir, 'state');
  const service = createCoordService({ path: coordDbPath(stateDir) });
  const host = await startCoordHost({ service, stateDir, mode: 'daemon', cwd: dir });
  try {
    const otherRoot = newParticipantId();
    const otherTs = Date.now();
    const otherParticipant: Participant = {
      id: newParticipantId(),
      address: participantAddress(newParticipantId()),
      rootId: otherRoot,
      parentId: null,
      depth: 0,
      role: 'outsider',
      sessionId: null,
      adapterId: null,
      model: null,
      cwd: '/workspace',
      state: 'running',
      turnCount: 0,
      createdAt: otherTs,
      updatedAt: otherTs,
    };
    const fixedAddress = participantAddress(otherParticipant.id);
    service.store.putParticipant({ ...otherParticipant, address: fixedAddress });

    const child = seedParticipant(service, host.coordinator, 'implementer');
    const issued = await service.authority.issue({
      subjectId: child.id,
      kind: 'participant',
      rootId: host.coordinator.rootId,
      parentId: host.coordinator.id,
      depth: 1,
    });
    const childClient = createCoordClient({
      endpoint: host.descriptor.endpoint,
      transport: host.descriptor.transport,
      token: issued.token,
    });
    await assert.rejects(
      () =>
        childClient.call('messages.send', {
          to: fixedAddress,
          kind: 'instruction',
          body: 'cross-root leak',
        }),
      (error: unknown) => error instanceof CoordError && error.code === 'UNAUTHORISED',
    );
    await assert.rejects(
      () =>
        childClient.call('messages.inbox', {
          to: fixedAddress,
        }),
      (error: unknown) => error instanceof CoordError && error.code === 'UNAUTHORISED',
    );
    // Ensure the typed id helper is exercised in this test as well.
    const unusedId: ParticipantId = newParticipantId();
    assert.ok(unusedId.startsWith('p_'));
  } finally {
    await host.close();
    await service.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('host close unlinks owned descriptor and token, but leaves files owned by another host', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-coord-host-close-'));
  const stateDir = join(dir, 'state');
  const service = createCoordService({ path: coordDbPath(stateDir) });
  const host = await startCoordHost({ service, stateDir, mode: 'daemon', cwd: dir });
  try {
    assert.equal(await readFile(host.paths.token, 'utf8').then((value) => value.includes(host.token)), true);
    await host.close();
    await assert.rejects(() => stat(host.paths.descriptor), { code: 'ENOENT' });
    await assert.rejects(() => stat(host.paths.token), { code: 'ENOENT' });
  } finally {
    await service.close();
  }

  const stateDir2 = join(dir, 'state2');
  const service2 = createCoordService({ path: coordDbPath(stateDir2) });
  const host2 = await startCoordHost({ service: service2, stateDir: stateDir2, mode: 'daemon', cwd: dir });
  try {
    const otherDescriptor = {
      ...host2.descriptor,
      pid: process.pid + 1,
    };
    await writeFile(host2.paths.descriptor, `${JSON.stringify(otherDescriptor)}\n`, 'utf8');
    await host2.close();
    const descriptorAfter = JSON.parse(await readFile(host2.paths.descriptor, 'utf8')) as { pid: number };
    assert.equal(descriptorAfter.pid, process.pid + 1);
    assert.equal((await readFile(host2.paths.token, 'utf8')).includes(host2.token), true);
  } finally {
    await rm(dir, { recursive: true, force: true });
    await service2.close();
  }
});
