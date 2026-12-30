/**
 * DIRECT — drives `advanceLock` and `releaseLock` from
 * `../src/lock/lock-protocol.ts` over an in-memory directory, one filesystem
 * step per action, while contenders interleave and crash at any point.
 *
 * State: three contenders (alive, finished, current protocol step), the files,
 * and a violation flag set by the fake filesystem.
 * Bounds: pids 1..3, one acquisition each (tokens are never reused), so claim
 * numbers reach at most 2.
 * Properties: at most one live contender owns the lock; an owner's lock names it;
 * nobody else replaces or removes a live contender's lock; no step both reads and
 * writes the lock file, which is what makes one action per step a sound model.
 * `release` is the exception: only a dead owner's token can be taken over, so
 * the lock cannot change under a live releaser.
 * Exclusions: a half-written lock file (the protocol only waits on it), a lock
 * file edited by something else, pid recycling (covered by start identities in
 * `test/repo-lock.test.ts`), real filesystem errors and `abandonTakeover`.
 */
import {
  advanceLock,
  type LockContender,
  type LockStep,
  parseLockOwner,
  releaseLock,
} from '../src/lock/lock-protocol.ts';

type Pid = 1 | 2 | 3;

interface Process {
  alive: boolean;
  finished: boolean;
  step: LockStep;
}

const LOCK = '/repo/.git/dirijen.lock';
const start = (): Process => ({ alive: true, finished: false, step: { phase: 'create' } });

const one: Process = start();
const two: Process = start();
const three: Process = start();
let files: { [path: string]: string } = {};
let stoleFromLiveOwner = false;
let lockRead = false;
let readThenWroteTheLock = false;

const processOf = (pid: number): Process => (pid === 1 ? one : pid === 2 ? two : three);
const tokenOf = (pid: number): string => (pid === 1 ? 't1' : pid === 2 ? 't2' : 't3');

/** Whether a live process other than `pid` currently has its name in the lock. */
const namesAnotherLiveProcess = (pid: number): boolean => {
  if (!(LOCK in files)) return false;
  const owner = parseLockOwner(files[LOCK] as string);
  return owner !== null && owner.pid !== pid && processOf(owner.pid).alive;
};

const writingLock = (pid: number, path: string) => {
  if (path !== LOCK) return;
  if (namesAnotherLiveProcess(pid)) stoleFromLiveOwner = true;
  if (lockRead) readThenWroteTheLock = true;
};

const contender = (pid: Pid): LockContender => ({
  path: LOCK,
  owner: { pid, token: tokenOf(pid) },
  files: {
    createExclusive: async (path, content) => {
      if (path in files) return false;
      files = { ...files, [path]: content };
      return true;
    },
    read: async (path) => {
      if (path === LOCK) lockRead = true;
      return path in files ? (files[path] as string) : null;
    },
    replace: async (path, content) => {
      writingLock(pid, path);
      files = { ...files, [path]: content };
    },
    remove: async (path) => {
      writingLock(pid, path);
      const { [path]: _removed, ...rest } = files;
      files = rest;
    },
  },
  isAlive: (owner) => processOf(owner.pid).alive,
});

export const step = async (pid: Pid) => {
  const process = processOf(pid);
  if (!process.alive || process.finished || process.step.phase === 'held') return;
  lockRead = false;
  const advanced = await advanceLock(contender(pid), process.step);
  process.step = advanced.next;
  lockRead = false;
};

export const release = async (pid: Pid) => {
  const process = processOf(pid);
  if (!process.alive || process.finished || process.step.phase !== 'held') return;
  process.finished = true;
  const flagged = readThenWroteTheLock;
  await releaseLock(contender(pid));
  readThenWroteTheLock = flagged;
  lockRead = false;
};

export const crash = (pid: Pid) => {
  processOf(pid).alive = false;
};

const owns = (process: Process): boolean =>
  process.alive && !process.finished && (process.step.phase === 'held' || process.step.phase === 'cleanup');

const namedBy = (token: string): boolean =>
  LOCK in files && parseLockOwner(files[LOCK] as string)?.token === token;

export const atMostOneLiveOwner = () => [one, two, three].filter(owns).length <= 1;
export const anOwnerIsNamedByTheLock = () =>
  (!owns(one) || namedBy('t1')) && (!owns(two) || namedBy('t2')) && (!owns(three) || namedBy('t3'));
export const neverStealsFromALiveOwner = () => !stoleFromLiveOwner;
export const noStepReadsThenWritesTheLock = () => !readThenWroteTheLock;
