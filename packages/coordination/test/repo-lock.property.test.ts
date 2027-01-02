/**
 * Lock protocol under random interleavings and crashes: at most one live owner,
 * a live owner's file is never touched by anyone else, and the lock never wedges.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as fc from 'fast-check';
import {
  advanceLock,
  type LockContender,
  type LockFiles,
  type LockStep,
  parseLockOwner,
  releaseLock,
} from '../src/lock/lock-protocol.ts';
import { fcParams } from './setup-fc.ts';

const LOCK = '/repo/.git/dirijen.lock';

function memoryFiles(entries: Map<string, string>): LockFiles {
  return {
    createExclusive: async (path, content) => {
      if (entries.has(path)) return false;
      entries.set(path, content);
      return true;
    },
    read: async (path) => entries.get(path) ?? null,
    replace: async (path, content) => void entries.set(path, content),
    remove: async (path) => void entries.delete(path),
  };
}

interface Process {
  alive: boolean;
  step: LockStep;
  contender: LockContender;
}

function world(size: number) {
  const entries = new Map<string, string>();
  const files = memoryFiles(entries);
  const processes: Process[] = [];
  for (let pid = 1; pid <= size; pid += 1) {
    processes.push({
      alive: true,
      step: { phase: 'create' },
      contender: {
        path: LOCK,
        owner: { pid, token: `t${pid}` },
        files,
        isAlive: (owner) => processes[owner.pid - 1]?.alive === true,
      },
    });
  }
  return { entries, processes };
}

const owns = (process: Process): boolean => process.step.phase === 'held' || process.step.phase === 'cleanup';

type Move = { readonly kind: 'step' | 'crash' | 'release'; readonly who: number };

const moves = fc.array(
  fc.record({
    kind: fc.oneof(
      { weight: 8, arbitrary: fc.constant('step' as const) },
      { weight: 1, arbitrary: fc.constant('crash' as const) },
      { weight: 1, arbitrary: fc.constant('release' as const) },
    ),
    who: fc.nat({ max: 3 }),
  }),
  { maxLength: 120 },
);

async function play(processes: Process[], move: Move): Promise<void> {
  const process = processes[move.who] as Process;
  if (!process.alive) return;
  if (move.kind === 'crash') process.alive = false;
  else if (move.kind === 'step') process.step = (await advanceLock(process.contender, process.step)).next;
  else if (process.step.phase === 'held') {
    await releaseLock(process.contender);
    process.step = { phase: 'create' };
  }
}

test('property: one live owner, whose lock nobody else touches', async () => {
  await fc.assert(
    fc.asyncProperty(moves, async (schedule) => {
      const { entries, processes } = world(4);
      for (const move of schedule) {
        await play(processes, move);
        const owners = processes.filter((process) => process.alive && owns(process));
        assert.ok(owners.length <= 1, 'two live owners');
        const [owner] = owners;
        if (owner !== undefined) {
          assert.equal(parseLockOwner(entries.get(LOCK) ?? '')?.token, owner.contender.owner.token);
        }
      }
    }),
    fcParams,
  );
});

test('property: whatever crashed, a surviving contender gets the lock', async () => {
  await fc.assert(
    fc.asyncProperty(moves, async (schedule) => {
      const { processes } = world(4);
      for (const move of schedule) await play(processes, move);
      const survivor = processes.find((process) => process.alive);
      if (survivor === undefined) return;
      // Everyone else dies where they stand, holding whatever they held.
      for (const other of processes) if (other !== survivor) other.alive = false;
      for (let i = 0; i < 200 && survivor.step.phase !== 'held'; i += 1) {
        survivor.step = (await advanceLock(survivor.contender, survivor.step)).next;
      }
      assert.equal(survivor.step.phase, 'held');
    }),
    fcParams,
  );
});

/** Every filesystem operation waits for the scheduler, so they interleave freely. */
function scheduled(files: LockFiles, scheduler: fc.Scheduler, alive: () => boolean): LockFiles {
  const run = async <T>(operation: () => Promise<T>): Promise<T> => {
    await scheduler.schedule(Promise.resolve());
    // A crashed process performs nothing more.
    if (!alive()) throw new Error('crashed');
    return operation();
  };
  return {
    createExclusive: (path, content) => run(() => files.createExclusive(path, content)),
    read: (path) => run(() => files.read(path)),
    replace: (path, content) => run(() => files.replace(path, content)),
    remove: (path) => run(() => files.remove(path)),
  };
}

test('property: critical sections never overlap, whatever order the filesystem calls land in', async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.scheduler(),
      fc.array(fc.option(fc.nat({ max: 8 }), { nil: undefined }), { minLength: 2, maxLength: 4 }),
      async (scheduler, crashAfter) => {
        const entries = new Map<string, string>();
        const alive = crashAfter.map(() => true);
        let inside = 0;
        const runs = crashAfter.map(async (dies, index) => {
          let operations = 0;
          const stillAlive = () => {
            if (dies !== undefined && operations++ >= dies) alive[index] = false;
            return alive[index] === true;
          };
          const contender: LockContender = {
            path: LOCK,
            owner: { pid: index, token: `t${index}` },
            files: scheduled(memoryFiles(entries), scheduler, stillAlive),
            isAlive: (owner) => alive[owner.pid] === true,
          };
          let step: LockStep = { phase: 'create' };
          for (let tries = 0; tries < 200 && step.phase !== 'held'; tries += 1) {
            step = (await advanceLock(contender, step)).next;
          }
          if (step.phase !== 'held') return;
          assert.equal(++inside, 1, 'two processes hold the lock');
          await scheduler.schedule(Promise.resolve());
          inside -= 1;
          await releaseLock(contender);
        });
        const settled = Promise.allSettled(runs);
        await scheduler.waitFor(settled);
        for (const [index, outcome] of (await settled).entries()) {
          if (outcome.status === 'rejected' && alive[index] === true) throw outcome.reason;
        }
      },
    ),
    fcParams,
  );
});

test('property: only a complete owner record parses, so partial writes are never taken over', async () => {
  await fc.assert(
    fc.property(fc.nat(), fc.stringMatching(/^[a-f0-9]{1,32}$/), fc.nat(), (pid, token, cut) => {
      const content = JSON.stringify({ pid, token });
      assert.deepEqual(parseLockOwner(content), { pid, token });
      assert.equal(parseLockOwner(content.slice(0, cut % content.length)), null);
    }),
    fcParams,
  );
  assert.equal(parseLockOwner(JSON.stringify({ pid: 1, token: '../../escape' })), null);
});
