import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { AgentEvent } from '@dirijen/protocol';
import { defineAdapter } from '@dirijen/protocol/adapter';
import { createDirijen } from '@dirijen/runtime';
import {
  CoordError,
  coordDbPath,
  createCoordService,
  dispatchCoordRequest,
  ensureCoordinatorParticipant,
} from '../src/index.ts';

function makeAttentionAdapter() {
  return defineAdapter({
    id: 'synth-attn',
    name: 'Synthetic Attention',
    tier: 'T1',
    probe: async () => ({
      installed: true,
      binary: 'synth-attn',
      version: '1.0.0',
      auth: { state: 'unknown' },
    }),
    capabilities: { streaming: true, resume: true },
    attention: {
      structured: true,
      kinds: ['permission', 'question'],
      outcomes: ['selected', 'answers'],
      persistence: 'none',
      policyBinding: false,
      policyIntercept: false,
    },
    auth: {
      allowed: ['none'],
      orchestratorConsumerOAuth: 'allowed',
      requiresUnmodifiedBinary: false,
    },
    models: async () => [{ id: 'm-attn', name: 'm-attn' }],
    async *run(): AsyncIterable<AgentEvent> {
      yield { type: 'turn.completed', stopReason: 'end_turn' };
    },
    async openSession() {
      return {
        nativeId: 'nat_attn',
        async *send(turn): AsyncIterable<AgentEvent> {
          if (turn.attention.onRequest) {
            await turn.attention.onRequest({
              kind: 'permission',
              behaviour: 'turn-ending',
              title: 'Run test suite?',
              options: [
                { id: 'allow', kind: 'allow_once', label: 'Allow once' },
                { id: 'deny', kind: 'reject_once', label: 'Deny' },
              ],
              canDefer: false,
            });
          }
          yield { type: 'turn.completed', stopReason: 'end_turn' };
        },
        async close() {},
      };
    },
  });
}

test('attention bridge: escalation meta, turn-ending not prematurely settled, self-answer rejected, first-answer wins', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dirijen-attn-'));
  const stateDir = join(dir, 'state');

  const dirijen = await createDirijen({
    stateDir,
    interactive: true,
    adapters: [makeAttentionAdapter()],
  });
  const service = createCoordService({
    path: coordDbPath(stateDir),
    dirijen,
    stateDir,
    settleDelayMs: 30,
  });

  try {
    const coord = ensureCoordinatorParticipant(service, { cwd: dir });
    const coordLease = await service.authority.issue({
      subjectId: coord.id,
      kind: 'coordinator',
      rootId: coord.rootId,
    });

    await service.catalog.upsert({
      id: 'attn-worker',
      title: 'Attention Worker',
      adapterId: 'synth-attn',
      model: 'm-attn',
      costTier: 'standard',
      capabilities: ['implement'],
      goodFor: 'Test attention',
      priority: 1,
      enabled: true,
    });

    const child = await service.participants.spawn({
      profileId: 'attn-worker',
      cwd: dir,
      role: 'worker',
      brief: 'Do work that asks permission.',
    });

    // Wait for escalation event
    const escWait = await service.journal.wait({
      afterSeq: 0,
      rootId: child.rootId,
      types: ['attention.escalated'],
      subjectId: child.id,
      timeoutMs: 2000,
    });
    assert.equal(escWait.settled, true);

    // Wait past settleDelayMs to verify turn-ending ask is NOT prematurely settled
    await new Promise((r) => setTimeout(r, 80));
    const blockedChild = await service.participants.get(child.id);
    assert.equal(blockedChild?.state, 'blocked');

    const inbox = await service.mailbox.inbox({
      to: coord.address,
      rootId: child.rootId,
      kind: ['escalation'],
    });
    assert.equal(inbox.length, 1);
    const escMsg = inbox[0];
    assert.ok(escMsg);
    assert.equal(escMsg.meta?.['behaviour'], 'turn-ending');
    assert.equal(escMsg.meta?.['generation'], 1);

    // Self-answer is forbidden
    const childLease = await service.authority.issue({
      subjectId: child.id,
      kind: 'participant',
      rootId: child.rootId,
      parentId: coord.id,
      depth: 1,
    });
    const selfRes = await dispatchCoordRequest(
      service,
      {
        id: 'req_self',
        auth: childLease.token,
        method: 'messages.reply',
        params: { messageId: escMsg.id, option: 'allow' },
      },
      () => Date.now(),
    );
    assert.equal(selfRes.kind, 'err');
    if (selfRes.kind === 'err') {
      assert.equal(selfRes.code, 'UNAUTHORISED');
    }

    // Coordinator resolves escalation
    const replyRes = await dispatchCoordRequest(
      service,
      {
        id: 'req_coord',
        auth: coordLease.token,
        method: 'messages.reply',
        params: { messageId: escMsg.id, option: 'allow' },
      },
      () => Date.now(),
    );
    assert.equal(replyRes.kind, 'ok');

    // Second answer fails (first-answer-wins)
    await assert.rejects(
      () => service.attention.resolve(escMsg.id, { type: 'selected', optionId: 'deny' }),
      (err: unknown) => err instanceof CoordError && err.code === 'INVALID_STATE',
    );
  } finally {
    await service.close();
    await dirijen.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

async function waitForAttention(check: () => boolean, timeoutMs = 2000): Promise<void> {
  const startedAt = Date.now();
  for (;;) {
    if (check()) return;
    if (Date.now() - startedAt > timeoutMs) throw new Error('timed out waiting for condition');
    await new Promise<void>((done) => {
      setTimeout(done, 10);
    });
  }
}

test('attention bridge: inline runtime attention answers resolve the matching mailbox escalation', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dirijen-attn-inline-'));
  const stateDir = join(dir, 'state');
  const dirijen = await createDirijen({
    stateDir,
    interactive: true,
    adapters: [makeAttentionAdapter()],
  });
  const service = createCoordService({
    path: coordDbPath(stateDir),
    dirijen,
    stateDir,
    settleDelayMs: 30,
  });

  try {
    ensureCoordinatorParticipant(service, { cwd: dir });
    await service.catalog.upsert({
      id: 'attn-worker',
      title: 'Attention Worker',
      adapterId: 'synth-attn',
      model: 'm-attn',
      costTier: 'standard',
      capabilities: ['implement'],
      goodFor: 'Test attention',
      priority: 1,
      enabled: true,
    });
    const child = await service.participants.spawn({
      profileId: 'attn-worker',
      cwd: dir,
      role: 'worker',
      brief: 'Ask for permission.',
    });
    await waitForAttention(
      () =>
        service.store.listMessages({
          rootId: child.rootId,
          kind: ['escalation'],
          status: ['pending', 'delivered'],
        }).length > 0,
    );
    const escalation = service.store.listMessages({
      rootId: child.rootId,
      kind: ['escalation'],
      status: ['pending', 'delivered'],
    })[0];
    assert.ok(escalation !== undefined);
    const requestId = escalation.meta?.['requestId'];
    const generation = escalation.meta?.['generation'];
    assert.equal(typeof requestId, 'string');
    assert.equal(typeof generation, 'number');
    const acceptance = await dirijen.attention.answer(
      child.sessionId as string,
      requestId as string,
      generation as number,
      { type: 'selected', optionId: 'allow' },
    );
    assert.equal(acceptance, 'accepted');
    await waitForAttention(() => service.store.getMessage(escalation.id)?.status === 'answered');
    const answered = service.store.getMessage(escalation.id);
    assert.equal(answered?.answer, 'allow');
    const resolvedEvents = service.store
      .readEvents({ rootId: child.rootId, types: ['attention.resolved'] })
      .events.filter((event) => event.data['requestId'] === requestId);
    assert.equal(resolvedEvents.length, 1);
  } finally {
    await service.close();
    await dirijen.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
