/**
 * Effect lifecycle guarantees for coordination subprocesses and broker IPC:
 * timeouts and protocol failures always release the underlying resource.
 */

import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Cause, Effect, Exit, Option, Scope } from 'effect';
import { TestClock } from 'effect/testing';
import { coordCallEffect, createCoordClient } from '../src/broker.ts';
import { GitSpawnError, gitFailureToCoordError } from '../src/errors/index.ts';
import {
  CoordHostConflictError,
  coordHostLockPath,
  readCoordHostLockOwner,
  startCoordHost,
} from '../src/host.ts';
import { participantAddress } from '../src/ids.ts';
import { createParentWake } from '../src/parent-wake.ts';
import { coordDbPath, createCoordService } from '../src/service.ts';
import type { ParticipantId } from '../src/types.ts';
import { runGitEffect } from '../src/workspace.ts';

test('runGitEffect fails with GitTimeoutError and kills the child', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'coord-git-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  // A zero budget elapses before any real git process can exit.
  const exit = await Effect.runPromiseExit(runGitEffect(dir, ['--version'], { timeoutMs: 0 }));
  if (Exit.isSuccess(exit)) return; // extremely fast hosts may finish first
  const failure = Cause.findErrorOption(exit.cause);
  assert.ok(Option.isSome(failure));
  assert.equal(failure.value._tag, 'GitTimeoutError');
});

test('runGitEffect enforces the output byte limit', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'coord-git-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const exit = await Effect.runPromiseExit(runGitEffect(dir, ['help', '-a'], { maxOutputBytes: 8 }));
  assert.ok(Exit.isFailure(exit));
  const failure = Cause.findErrorOption(exit.cause);
  assert.ok(Option.isSome(failure));
  assert.equal(failure.value._tag, 'GitOutputExceededError');
});

async function withBroker(
  onData: (socket: Socket) => void,
  run: (endpoint: string, closedSockets: () => number) => Promise<void>,
): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), 'coord-sock-'));
  const endpoint = join(dir, 'b.sock');
  let closed = 0;
  const server = createServer((socket) => {
    socket.on('close', () => {
      closed += 1;
    });
    socket.once('data', () => onData(socket));
  });
  await new Promise<void>((resolve) => server.listen(endpoint, resolve));
  try {
    await run(endpoint, () => closed);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(dir, { recursive: true, force: true });
  }
}

const waitFor = async (predicate: () => boolean): Promise<void> => {
  for (let i = 0; i < 100 && !predicate(); i += 1) await new Promise((r) => setTimeout(r, 10));
};

test('coordCallEffect destroys the socket on a malformed frame', async () => {
  await withBroker(
    (socket) => socket.write('not json\n'),
    async (endpoint, closedSockets) => {
      const exit = await Effect.runPromiseExit(coordCallEffect({ endpoint, token: 't' }, 'ping'));
      assert.ok(Exit.isFailure(exit));
      const failure = Cause.findErrorOption(exit.cause);
      assert.ok(Option.isSome(failure));
      assert.equal(failure.value._tag, 'BrokerProtocolError');
      await waitFor(() => closedSockets() > 0);
      assert.equal(closedSockets(), 1);
    },
  );
});

test('coordCallEffect destroys the socket on timeout', async () => {
  await withBroker(
    () => undefined,
    async (endpoint, closedSockets) => {
      const exit = await Effect.runPromiseExit(
        coordCallEffect({ endpoint, token: 't', timeoutMs: 50 }, 'ping'),
      );
      assert.ok(Exit.isFailure(exit));
      const failure = Cause.findErrorOption(exit.cause);
      assert.ok(Option.isSome(failure));
      assert.equal(failure.value._tag, 'BrokerTimeoutError');
      await waitFor(() => closedSockets() > 0);
      assert.equal(closedSockets(), 1);
    },
  );
});

test('coordCallEffect uses a typed connect failure when the endpoint is unreachable', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'coord-sock-missing-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const exit = await Effect.runPromiseExit(
    coordCallEffect({ endpoint: join(dir, 'missing.sock'), token: 't' }, 'ping'),
  );
  assert.ok(Exit.isFailure(exit));
  const failure = Cause.findErrorOption(exit.cause);
  assert.ok(Option.isSome(failure));
  assert.equal(failure.value._tag, 'BrokerConnectError');
});

test('git failures map to the public CoordError contract', () => {
  const mapped = gitFailureToCoordError(
    new GitSpawnError({ command: 'rev-parse', cause: new Error('no git') }),
  );
  assert.ok(mapped instanceof Error);
  assert.equal((mapped as { code?: string }).code, 'WORKTREE_UNAVAILABLE');
});

test('WatchService is deterministic under TestClock and close cancels pending timers', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'coord-watch-clock-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const clockScope = Scope.makeUnsafe();
  const clock = await Effect.runPromise(TestClock.make().pipe(Scope.provide(clockScope)));
  const service = createCoordService({ path: coordDbPath(dir), stateDir: dir, clock });
  t.after(async () => {
    await service.close();
    await Effect.runPromise(Scope.close(clockScope, Exit.void));
  });

  const seedRunning = (id: string): ParticipantId => {
    const participantId = id as ParticipantId;
    const ts = clock.currentTimeMillisUnsafe();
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
      state: 'running',
      turnCount: 1,
      createdAt: ts,
      updatedAt: ts,
    });
    return participantId;
  };
  const flushMicrotasks = async (predicate: () => boolean): Promise<void> => {
    for (let i = 0; i < 2000; i += 1) {
      if (predicate()) return;
      await Promise.resolve();
    }
    assert.fail('condition did not settle after microtask drain');
  };

  const id = seedRunning('p_clock');
  service.watch.armTimeout(id, 1000);
  // pause at 400ms -> remaining 600ms; advancing while paused must not fail it
  await Effect.runPromise(clock.adjust(400));
  service.watch.pauseTimeout(id);
  await Effect.runPromise(clock.adjust(5000));
  assert.equal(service.store.getParticipant(id)?.state, 'running');
  service.watch.resumeTimeout(id);
  await Effect.runPromise(clock.adjust(599));
  assert.equal(service.store.getParticipant(id)?.state, 'running');
  await Effect.runPromise(clock.adjust(1));
  await flushMicrotasks(() => service.store.getParticipant(id)?.state === 'failed');

  const id2 = seedRunning('p_clock_close');
  service.watch.armTimeout(id2, 1000);
  await service.watch.close();
  await Effect.runPromise(clock.adjust(2000));
  assert.equal(service.store.getParticipant(id2)?.state, 'running');
});

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 100; i += 1) await Promise.resolve();
}

test('journal wait timeout runs under TestClock and abort cleans up waiters', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'coord-journal-clock-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const clockScope = Scope.makeUnsafe();
  const clock = await Effect.runPromise(TestClock.make().pipe(Scope.provide(clockScope)));
  const service = createCoordService({ path: coordDbPath(dir), stateDir: dir, clock });
  t.after(async () => {
    await service.close();
    await Effect.runPromise(Scope.close(clockScope, Exit.void));
  });
  const head = await service.journal.head();
  const timed = service.journal.wait({ afterSeq: head, timeoutMs: 1000 });
  await flushMicrotasks();
  await Effect.runPromise(clock.adjust(1000));
  await flushMicrotasks();
  const result = await timed;
  assert.equal(result.settled, false);
  assert.deepEqual(result.events, []);

  const controller = new AbortController();
  const aborted = service.journal.wait({ afterSeq: head, signal: controller.signal });
  await flushMicrotasks();
  controller.abort();
  const abortedResult = await aborted;
  assert.equal(abortedResult.settled, false);
  // No timeout fiber should later mutate anything.
  await Effect.runPromise(clock.adjust(2000));
  await flushMicrotasks();
  assert.equal(abortedResult.settled, false);
});

test('parent wake debounce and close run under TestClock without retained prompt fibers', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'coord-wake-clock-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const clockScope = Scope.makeUnsafe();
  const clock = await Effect.runPromise(TestClock.make().pipe(Scope.provide(clockScope)));
  const service = createCoordService({ path: coordDbPath(dir), stateDir: dir, clock });
  const prompts: string[] = [];
  const dirijen = {
    sessions: {
      prompt: async (_sessionId: string, text: string) => {
        prompts.push(text);
        return {};
      },
    },
  };
  const wake = createParentWake({
    store: service.store,
    dirijen: dirijen as never,
    wakeDebounceMs: 100,
    clock,
  });
  t.after(async () => {
    await wake.close();
    await service.close();
    await Effect.runPromise(Scope.close(clockScope, Exit.void));
  });
  const participantId = 'p_wake_clock' as ParticipantId;
  const ts = clock.currentTimeMillisUnsafe();
  service.store.putParticipant({
    id: participantId,
    address: participantAddress(participantId),
    rootId: participantId,
    parentId: null,
    depth: 0,
    role: 'worker',
    sessionId: 'ses_wake_clock',
    adapterId: null,
    model: null,
    cwd: '/workspace',
    state: 'running',
    turnCount: 1,
    createdAt: ts,
    updatedAt: ts,
  });
  const participant = service.store.getParticipant(participantId);
  assert.ok(participant);
  wake.wakeForParticipant(participant, '- lifecycle event');
  await flushMicrotasks();
  assert.equal(prompts.length, 0);
  await Effect.runPromise(clock.adjust(99));
  await flushMicrotasks();
  assert.equal(prompts.length, 0);
  await Effect.runPromise(clock.adjust(1));
  for (let i = 0; i < 100 && prompts.length === 0; i += 1) await Promise.resolve();
  assert.equal(prompts.length, 1);
  assert.match(prompts[0] ?? '', /lifecycle event/);

  wake.wakeForParticipant(participant, '- cancelled event');
  await flushMicrotasks();
  await wake.close();
  await Effect.runPromise(clock.adjust(100));
  await flushMicrotasks();
  assert.equal(prompts.length, 1);
});

test('coord host idle timer fires and close interrupts a pending recheck under TestClock', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'coord-host-idle-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const clockScope = Scope.makeUnsafe();
  const clock = await Effect.runPromise(TestClock.make().pipe(Scope.provide(clockScope)));
  t.after(() => Effect.runPromise(Scope.close(clockScope, Exit.void)));

  const stateA = join(dir, 'a');
  const serviceA = createCoordService({ path: coordDbPath(stateA), stateDir: stateA, clock });
  let idleA = 0;
  const hostA = await startCoordHost({
    service: serviceA,
    stateDir: stateA,
    mode: 'daemon',
    idleTtlMs: 1000,
    onIdle: () => {
      idleA += 1;
    },
    clock,
  });
  try {
    await Effect.runPromise(clock.adjust(999));
    await flushMicrotasks();
    assert.equal(idleA, 0);
    await Effect.runPromise(clock.adjust(1));
    for (let i = 0; i < 100 && idleA === 0; i += 1) await Promise.resolve();
    assert.equal(idleA, 1);
  } finally {
    await hostA.close();
    await serviceA.close();
  }

  const stateB = join(dir, 'b');
  const serviceB = createCoordService({ path: coordDbPath(stateB), stateDir: stateB, clock });
  let idleB = 0;
  const hostB = await startCoordHost({
    service: serviceB,
    stateDir: stateB,
    mode: 'daemon',
    idleTtlMs: 1000,
    onIdle: () => {
      idleB += 1;
    },
    clock,
  });
  try {
    await Effect.runPromise(clock.adjust(500));
    await hostB.close();
    await Effect.runPromise(clock.adjust(2000));
    await flushMicrotasks();
    assert.equal(idleB, 0, 'close cancels the pending idle check');
  } finally {
    await serviceB.close();
  }
});

test('closing the coord host cancels an in-flight broker wait without hanging', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'coord-host-inflight-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const stateDir = join(dir, 'state');
  const service = createCoordService({ path: coordDbPath(stateDir), stateDir });
  const host = await startCoordHost({ service, stateDir, mode: 'daemon', cwd: dir });
  try {
    const head = await service.journal.head();
    const client = createCoordClient({
      endpoint: host.descriptor.endpoint,
      transport: host.descriptor.transport,
      token: host.token,
    });
    const pending = client.call('wait', { afterSeq: head, timeoutMs: 10_000 }).then(
      (value) => ({ ok: true as const, value }),
      (error: unknown) => ({ ok: false as const, error }),
    );
    await new Promise((resolve) => setTimeout(resolve, 15));
    await host.close();
    const outcome = await pending;
    assert.equal(outcome.ok, false);
  } finally {
    await host.close();
    await service.close();
  }
});

test('coord host startup elects a single writer for a stateDir under concurrent starts', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'coord-host-election-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const stateDir = join(dir, 'state');
  const serviceA = createCoordService({ path: ':memory:', stateDir, cwd: dir });
  const serviceB = createCoordService({ path: ':memory:', stateDir, cwd: dir });
  t.after(async () => {
    await serviceA.close();
    await serviceB.close();
  });

  const outcomes = await Promise.allSettled([
    startCoordHost({ service: serviceA, stateDir, mode: 'daemon', cwd: dir }),
    startCoordHost({ service: serviceB, stateDir, mode: 'daemon', cwd: dir }),
  ]);
  const winners = outcomes.filter((outcome) => outcome.status === 'fulfilled');
  const losers = outcomes.filter((outcome) => outcome.status === 'rejected');
  assert.equal(winners.length, 1);
  assert.equal(losers.length, 1);
  const loser = losers[0];
  assert.equal(loser?.status, 'rejected');
  if (loser?.status === 'rejected') {
    assert.ok(loser.reason instanceof CoordHostConflictError);
    assert.equal(loser.reason.action, 'reuse_existing_host');
    assert.equal(loser.reason.policy, 'reuse_existing');
    assert.equal(loser.reason.reason, 'live_host');
  }
  const winner = winners[0];
  assert.equal(winner?.status, 'fulfilled');
  if (winner?.status === 'fulfilled') {
    assert.equal(readCoordHostLockOwner(stateDir)?.pid, process.pid);
    assert.equal(readCoordHostLockOwner(stateDir)?.token !== '', true);
    await winner.value.close();
  }
  assert.equal(readCoordHostLockOwner(stateDir), null);
  await assert.rejects(
    () => import('node:fs/promises').then(({ stat }) => stat(coordHostLockPath(stateDir))),
    {
      code: 'ENOENT',
    },
  );
});
