import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { AgentEvent, Dirijen, SessionLaunch, StreamItem } from '@dirijen/protocol';
import { defineAdapter } from '@dirijen/protocol/adapter';
import { createDirijen } from '@dirijen/runtime';
import {
  CoordError,
  coordDbPath,
  createCoordService,
  type ParticipantId,
  participantAddress,
  watchReconnectDelayMs,
} from '../src/index.ts';

function makeSessionAdapter(opts: {
  id: string;
  models: readonly string[];
  launches?: SessionLaunch[];
  emitAttention?: boolean;
  delayMs?: number;
}) {
  return defineAdapter({
    id: opts.id,
    name: `Adapter ${opts.id}`,
    tier: 'T1',
    probe: async () => ({
      installed: true,
      binary: opts.id,
      version: '1.0.0',
      auth: { state: 'unknown' },
    }),
    capabilities: { streaming: true, resume: true },
    attention: { structured: opts.emitAttention === true },
    onNoAnswer: 'deny',
    auth: {
      allowed: ['none'],
      orchestratorConsumerOAuth: 'allowed',
      requiresUnmodifiedBinary: false,
    },
    models: async () => opts.models.map((m) => ({ id: m, name: m })),
    async *run(): AsyncIterable<AgentEvent> {
      yield { type: 'turn.completed', stopReason: 'end_turn' };
    },
    async openSession(launch) {
      opts.launches?.push(launch);
      return {
        nativeId: `nat_${opts.launches?.length ?? 1}`,
        async *send(): AsyncIterable<AgentEvent> {
          if (opts.delayMs) {
            await new Promise((r) => setTimeout(r, opts.delayMs));
          }
          if (opts.emitAttention) {
            yield {
              type: 'permission.request',
              request: {
                id: 'req_1',
                sessionId: 'ses_x',
                kind: 'question',
                behaviour: 'turn-ending',
                title: 'Need clarification',
                generation: 1,
                canDefer: false,
                createdAt: Date.now(),
              },
            };
          } else {
            yield { type: 'text.delta', text: 'Done from synthetic child.' };
          }
          yield { type: 'turn.completed', stopReason: 'end_turn' };
        },
        async close() {},
      };
    },
  });
}

test('participant & watch: spawn with model + sanitized env, implicit settle, and explicit_only', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dirijen-pw-'));
  const stateDir = join(dir, 'state');
  const launches: SessionLaunch[] = [];

  const prevWebSecret = process.env['DIRIJEN_WEB_PASSWORD'];
  process.env['DIRIJEN_WEB_PASSWORD'] = 'super-secret-web-pw';

  const dirijen = await createDirijen({
    stateDir,
    adapters: [makeSessionAdapter({ id: 'synth-pw', models: ['m-econ', 'm-std'], launches })],
  });
  const service = createCoordService({
    path: coordDbPath(stateDir),
    dirijen,
    stateDir,
    settleDelayMs: 30,
  });

  try {
    await service.catalog.upsert({
      id: 'scout',
      title: 'Scout',
      adapterId: 'synth-pw',
      model: 'm-econ',
      costTier: 'economy',
      capabilities: ['explore'],
      goodFor: 'Exploration',
      priority: 1,
      enabled: true,
    });

    const p1 = await service.participants.spawn({
      match: { capabilities: ['explore'] },
      cwd: dir,
      role: 'scout',
      name: 'scout',
      brief: 'Explore the repo.',
    });
    assert.equal(p1.profileId, 'scout');
    assert.equal(p1.model, 'm-econ');
    assert.equal(p1.costTier, 'economy');
    assert.equal(p1.turnCount, 1);

    // Wait for implicit settlement
    const waitRes = await service.journal.wait({
      afterSeq: 0,
      rootId: p1.rootId,
      types: ['participant.settled'],
      subjectId: p1.id,
      timeoutMs: 2000,
    });
    assert.equal(waitRes.settled, true);
    const settledP1 = await service.participants.get(p1.id);
    assert.equal(settledP1?.state, 'completed');
    assert.equal(settledP1?.reportSource, 'implicit_turn_end');
    assert.equal(settledP1?.report?.summary, 'Done from synthetic child.');

    // Verify env sanitization: DIRIJEN_AGENT_* present, DIRIJEN_WEB_* stripped
    assert.ok(launches.length >= 1);
    assert.equal(launches[0]?.env?.['DIRIJEN_AGENT_ID'], p1.id);
    assert.ok(launches[0]?.env?.['DIRIJEN_AGENT_TOKEN']?.startsWith('drj_agent_'));
    assert.equal(launches[0]?.env?.['DIRIJEN_WEB_PASSWORD'], undefined);

    // Spawn with explicit_only -> stays 'waiting' after turn.completed until report is called
    const p2 = await service.participants.spawn({
      profileId: 'scout',
      cwd: dir,
      role: 'council-peer',
      name: 'peer',
      brief: 'Debate round 1.',
      autoSettle: 'explicit_only',
    });
    await service.journal.wait({
      afterSeq: 0,
      rootId: p2.rootId,
      types: ['participant.turn.completed'],
      subjectId: p2.id,
      timeoutMs: 2000,
    });
    await new Promise((r) => setTimeout(r, 80));
    const waitingP2 = await service.participants.get(p2.id);
    assert.equal(waitingP2?.state, 'waiting');

    // Explicit report settles p2
    const reported = await service.watch.recordReport({
      participantId: p2.id,
      outcome: 'succeeded',
      summary: 'Final vote: option A',
    });
    assert.equal(reported.state, 'completed');
    assert.equal(reported.reportSource, 'explicit_cli');
  } finally {
    if (prevWebSecret === undefined) delete process.env['DIRIJEN_WEB_PASSWORD'];
    else process.env['DIRIJEN_WEB_PASSWORD'] = prevWebSecret;
    await service.close();
    await dirijen.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('participant & watch: multi-root isolation, cancel cascade, and startup crash reconciliation', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dirijen-pw-root-'));
  const stateDir = join(dir, 'state');

  const dirijen = await createDirijen({
    stateDir,
    adapters: [makeSessionAdapter({ id: 'synth-r', models: ['m-1'], delayMs: 200 })],
  });
  const service = createCoordService({ path: coordDbPath(stateDir), dirijen, stateDir });

  try {
    await service.catalog.upsert({
      id: 'worker',
      title: 'Worker',
      adapterId: 'synth-r',
      model: 'm-1',
      costTier: 'standard',
      capabilities: ['implement'],
      goodFor: 'General work',
      priority: 1,
      enabled: true,
    });

    const pRootA = await service.participants.spawn({
      profileId: 'worker',
      cwd: join(dir, 'repo-a'),
      role: 'worker-a',
      brief: 'Work A',
      scopes: ['spawn', 'message', 'inbox', 'report', 'cancel-self', 'cancel-child', 'journal-read'],
    });
    const pRootB = await service.participants.spawn({
      profileId: 'worker',
      cwd: join(dir, 'repo-b'),
      role: 'worker-b',
      brief: 'Work B',
    });
    assert.notEqual(pRootA.rootId, pRootB.rootId);

    const eventsA = await service.journal.read({ rootId: pRootA.rootId });
    assert.ok(eventsA.events.every((e) => e.rootId === pRootA.rootId));

    // Cancel A
    await service.participants.cancel(pRootA.id, 'test_cancel', { cascade: true });
    const afterCancel = await service.participants.get(pRootA.id);
    assert.equal(afterCancel?.state, 'cancelled');

    // Enforce maxTurnsPerParticipant on repeated prompts
    const capped = await service.participants.spawn({
      profileId: 'worker',
      cwd: join(dir, 'repo-c'),
      role: 'looper',
      brief: 'Turn 1',
      caps: { maxTurnsPerParticipant: 2 },
    });
    // Enforce persisted attenuated caps.maxTurnsPerParticipant (2)
    await service.participants.prompt(capped.id, 'Followup 1', { onBusy: 'queue' });
    await assert.rejects(
      () => service.participants.prompt(capped.id, 'Too many', { onBusy: 'queue' }),
      (err: unknown) => err instanceof CoordError && err.code === 'CAP_EXCEEDED',
    );
  } finally {
    await service.close();
    await dirijen.close();
  }

  // Simulate restart: non-terminal participants with dead sessions become failed('host_restarted')
  const dirijen2 = await createDirijen({
    stateDir,
    adapters: [makeSessionAdapter({ id: 'synth-r', models: ['m-1'] })],
  });
  const service2 = createCoordService({ path: coordDbPath(stateDir), dirijen: dirijen2, stateDir });
  try {
    // Seed a synthetic running participant whose session is idle after restart
    const runningId = 'p_reconcile_1' as ParticipantId;
    const all = await service2.participants.list();
    const nonTerminal = all.find((p) => p.sessionId !== null && p.state === 'running');
    assert.ok(nonTerminal !== undefined);

    await service2.reconcileOnBoot();
    const reconciled = await service2.participants.get(nonTerminal.id);
    assert.equal(reconciled?.state, 'failed');
    assert.equal(reconciled?.error, 'host_restarted');
    void runningId;
  } finally {
    await service2.close();
    await dirijen2.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

function streamOf(
  items: readonly StreamItem[],
  behavior: 'done' | 'error' | 'hang' = 'done',
): AsyncIterable<StreamItem> {
  return {
    [Symbol.asyncIterator]() {
      let index = 0;
      let released: (() => void) | null = null;
      return {
        next: async (): Promise<IteratorResult<StreamItem>> => {
          const item = items[index];
          if (item !== undefined) {
            index += 1;
            return { done: false, value: item };
          }
          if (behavior === 'error') throw new Error('synthetic runtime iterator failure');
          if (behavior === 'hang') {
            await new Promise<void>((resolve) => {
              released = resolve;
            });
          }
          return { done: true, value: undefined };
        },
        return: async (): Promise<IteratorResult<StreamItem>> => {
          released?.();
          return { done: true, value: undefined };
        },
      };
    },
  };
}

const waitForCondition = async (predicate: () => boolean, label: string): Promise<void> => {
  for (let i = 0; i < 500; i += 1) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  assert.fail(`condition did not settle: ${label}`);
};

test('watch: iterator end/error auto-resubscribes with bounded backoff and reconciles missed events', async () => {
  assert.equal(watchReconnectDelayMs(0, { reconnectInitialDelayMs: 50, reconnectMaxDelayMs: 200 }), 50);
  assert.equal(watchReconnectDelayMs(2, { reconnectInitialDelayMs: 50, reconnectMaxDelayMs: 200 }), 200);
  assert.equal(watchReconnectDelayMs(30, { reconnectInitialDelayMs: 50, reconnectMaxDelayMs: 200 }), 200);

  const dir = mkdtempSync(join(tmpdir(), 'dirijen-pw-reconnect-'));
  const stateDir = join(dir, 'state');
  const dirijen = await createDirijen({
    stateDir,
    adapters: [makeSessionAdapter({ id: 'synth-watch', models: ['m-1'] })],
  });
  const filters: Array<{ readonly since?: number } | undefined> = [];
  const historyFilters: Array<{ readonly since?: number } | undefined> = [];
  let subscriptionCount = 0;
  const firstItem: StreamItem = {
    stream: 'agent',
    seq: 1,
    at: 1,
    sessionId: 'ses_watch',
    adapterId: 'synth-watch',
    parentSessionId: null,
    event: { type: 'text.delta', text: 'buffered' },
  };
  const missedItem: StreamItem = {
    stream: 'agent',
    seq: 2,
    at: 2,
    sessionId: 'ses_watch',
    adapterId: 'synth-watch',
    parentSessionId: null,
    event: { type: 'turn.completed', stopReason: 'end_turn' },
  };
  const fakeEvents: Dirijen['events'] = {
    subscribe: (filter) => {
      filters.push(filter);
      subscriptionCount += 1;
      if (subscriptionCount === 1) return streamOf([firstItem], 'error');
      return streamOf([], 'hang');
    },
    history: async (filter) => {
      historyFilters.push(filter);
      return filter?.since === 1 ? [missedItem] : [];
    },
    agentHistory: async () => [],
    lastSeq: async () => 2,
  };
  const wrapped = new Proxy(dirijen, {
    get(target, prop, receiver) {
      if (prop === 'events') return fakeEvents;
      return Reflect.get(target, prop, receiver);
    },
  });
  const service = createCoordService({
    path: coordDbPath(stateDir),
    dirijen: wrapped,
    stateDir,
    settleDelayMs: 5_000,
    watchLimits: { reconnectInitialDelayMs: 5, reconnectMaxDelayMs: 10 },
  });
  try {
    const participantId = 'p_watch_reconnect' as ParticipantId;
    const ts = Date.now();
    service.store.putParticipant({
      id: participantId,
      address: participantAddress(participantId),
      rootId: participantId,
      parentId: null,
      depth: 0,
      role: 'worker',
      sessionId: 'ses_watch',
      adapterId: 'synth-watch',
      model: 'm-1',
      cwd: '/workspace',
      state: 'running',
      turnCount: 1,
      createdAt: ts,
      updatedAt: ts,
    });
    await service.watch.watch(participantId);
    await waitForCondition(
      () => subscriptionCount >= 2 && filters.length >= 2,
      'auto-resubscribe after iterator error',
    );
    assert.equal(filters[0], undefined);
    assert.deepEqual(historyFilters[0], { since: 1 });
    assert.deepEqual(filters[1], { since: 2 });
    const journal = await service.journal.read({
      rootId: participantId,
      types: ['participant.turn.completed'],
    });
    assert.equal(journal.events.length, 1, 'missed turn.completed was reconciled exactly once');
  } finally {
    await service.close();
  }
  const callsAtClose = filters.length;
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.equal(filters.length, callsAtClose, 'close cancels active subscription/reconnect');
  await dirijen.close();
  rmSync(dir, { recursive: true, force: true });
});

test('watch: close cancels a pending resubscribe backoff timer', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dirijen-pw-reconnect-close-'));
  const stateDir = join(dir, 'state');
  const dirijen = await createDirijen({
    stateDir,
    adapters: [makeSessionAdapter({ id: 'synth-watch-close', models: ['m-1'] })],
  });
  let subscriptionCount = 0;
  const fakeEvents: Dirijen['events'] = {
    subscribe: () => {
      subscriptionCount += 1;
      return streamOf([], 'done');
    },
    history: async () => [],
    agentHistory: async () => [],
    lastSeq: async () => 0,
  };
  const wrapped = new Proxy(dirijen, {
    get(target, prop, receiver) {
      if (prop === 'events') return fakeEvents;
      return Reflect.get(target, prop, receiver);
    },
  });
  const service = createCoordService({
    path: coordDbPath(stateDir),
    dirijen: wrapped,
    stateDir,
    watchLimits: { reconnectInitialDelayMs: 80, reconnectMaxDelayMs: 80 },
  });
  try {
    const participantId = 'p_watch_close' as ParticipantId;
    const ts = Date.now();
    service.store.putParticipant({
      id: participantId,
      address: participantAddress(participantId),
      rootId: participantId,
      parentId: null,
      depth: 0,
      role: 'worker',
      sessionId: null,
      adapterId: null,
      model: null,
      cwd: '/workspace',
      state: 'waiting',
      turnCount: 0,
      createdAt: ts,
      updatedAt: ts,
    });
    await service.watch.watch(participantId);
    await waitForCondition(() => subscriptionCount === 1, 'initial subscription');
    await service.close();
    assert.equal(subscriptionCount, 1);
    await new Promise((resolve) => setTimeout(resolve, 130));
    assert.equal(subscriptionCount, 1, 'no resubscribe after close');
  } finally {
    await service.close().catch(() => undefined);
    await dirijen.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
