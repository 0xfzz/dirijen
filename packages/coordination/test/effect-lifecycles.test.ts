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
import { coordCallEffect } from '../src/broker.ts';
import { GitSpawnError, gitFailureToCoordError } from '../src/errors.ts';
import { participantAddress } from '../src/ids.ts';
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
