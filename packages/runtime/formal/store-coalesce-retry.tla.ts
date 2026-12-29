/**
 * DIRECT — failed coalesced writes retain intent and bounded retries never erase newer touches.
 * Fresh fake writer per scenario; scheduler is an explicit bounded array, never a timer.
 * State: selected case, completed flag, writes, pending retries, in-memory session titles.
 */

import type { Session } from '@dirijen/protocol';
import type { AdapterCtx } from '@dirijen/protocol/adapter';
import { createCoalescedSessionWriter } from '../src/store/coalesce.ts';

type Scenario = 'older-fails' | 'newer-wins';
let scenario: Scenario | 'none' = 'none';
let completed = false;
let caseHolds = false;
let observedWrites = 0;
let queuedRetries = 0;
const ctx: Pick<AdapterCtx, 'log'> = {
  log: {
    debug() {},
    info() {},
    warn() {},
    error() {},
  },
};

function entry(title: string, updatedAt: number): Session {
  return {
    id: 's1',
    adapterId: 'fake',
    parentSessionId: null,
    cwd: '/workspace',
    title,
    state: 'idle',
    nativeId: null,
    forkFrom: null,
    commands: [],
    availableModes: [],
    availableEfforts: [],
    createdAt: 0,
    updatedAt,
    lastSeq: 0,
    pendingAttention: [],
    generation: 1,
    preAuthorized: false,
    onNoAnswer: 'deny',
    preAuthorize: null,
  };
}

export const runCase = async (selected: Scenario): Promise<void> => {
  if (scenario !== 'none') return;
  scenario = selected;
  const dirty = new Map<string, Session>();
  const queued: Array<() => void> = [];
  let fail = true;
  const writer = createCoalescedSessionWriter({
    ctx,
    dirtySessions: dirty,
    readOnly: false,
    isClosed: () => false,
    maxRetries: 1,
    scheduleRetry: (retry) => {
      queued.push(retry);
    },
    writeDirty(values) {
      observedWrites += 1;
      if (fail && values[0]?.title === 'old') throw new Error('synthetic write failure');
    },
  });
  dirty.set('s1', entry('old', 1));
  writer.schedule();
  await Promise.resolve();
  caseHolds = dirty.size === 1;
  if (selected === 'newer-wins') {
    dirty.set('s1', entry('newer', 2));
    fail = false;
  }
  queuedRetries = queued.length;
  for (const retry of queued.splice(0)) retry();
  if (selected === 'older-fails') {
    caseHolds &&= dirty.size === 1 && dirty.get('s1')?.title === 'old';
  } else {
    caseHolds &&= dirty.size === 0;
  }
  completed = true;
};

export const failedSnapshotsAreRetained = (): boolean =>
  scenario === 'older-fails' ? completed && caseHolds : true;
export const newerSnapshotsSurviveRetry = (): boolean =>
  scenario === 'newer-wins' ? completed && caseHolds : true;
export const retryElapsedIsBounded = (): boolean =>
  !completed || (queuedRetries === 1 && observedWrites === 2);
