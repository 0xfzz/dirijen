/** Focused tests for process-tree signaling, git runner teardown, and liveness edge cases. */

import assert from 'node:assert/strict';
import type { ChildProcess, SpawnOptions, spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import { createCliGitRunner, isProcessAlive, signalProcessTree } from '../src/index.ts';

function createFakeChild(pid?: number): {
  child: ChildProcess;
  directKills: Array<NodeJS.Signals | undefined>;
} {
  const emitter = new EventEmitter();
  const stdout = new EventEmitter();
  const stderr = new EventEmitter();
  const stdin = Object.assign(new EventEmitter(), {
    write: () => true,
    end: () => undefined,
  });
  const directKills: Array<NodeJS.Signals | undefined> = [];
  const child = Object.assign(emitter, {
    pid,
    stdout,
    stderr,
    stdin,
    kill: (signal?: NodeJS.Signals) => {
      directKills.push(signal);
      return true;
    },
  }) as unknown as ChildProcess;
  return { child, directKills };
}

test('signalProcessTree targets -pid on POSIX group kill and falls back to child.kill', () => {
  const groupKills: Array<[number, NodeJS.Signals | undefined]> = [];
  const first = createFakeChild(4321);
  signalProcessTree(first.child, 'SIGTERM', true, (pid, signal) => {
    groupKills.push([pid, signal]);
  });
  assert.deepEqual(groupKills, [[-4321, 'SIGTERM']]);
  assert.deepEqual(first.directKills, []);

  // When group kill throws (e.g. EPERM/ESRCH), fall back to direct child.kill.
  const fallback = createFakeChild(4321);
  signalProcessTree(fallback.child, 'SIGKILL', true, () => {
    throw new Error('ESRCH');
  });
  assert.deepEqual(fallback.directKills, ['SIGKILL']);

  // Non-group mode (e.g. win32) skips process.kill(-pid).
  const winGroupKills: number[] = [];
  const nonGroup = createFakeChild(4321);
  signalProcessTree(nonGroup.child, 'SIGTERM', false, (pid) => {
    winGroupKills.push(pid);
  });
  assert.deepEqual(winGroupKills, []);
  assert.deepEqual(nonGroup.directKills, ['SIGTERM']);

  // Missing or invalid pid falls back to direct child.kill.
  const noPid = createFakeChild(undefined);
  signalProcessTree(noPid.child, 'SIGTERM', true, () => {
    throw new Error('should not be called');
  });
  assert.deepEqual(noPid.directKills, ['SIGTERM']);
});

test('createCliGitRunner spawns detached without Node signal option and stops child on timeout', async () => {
  const captured: {
    opts?: SpawnOptions;
    child?: ChildProcess;
    directKills?: Array<NodeJS.Signals | undefined>;
  } = {};
  const spawnFn = ((_cmd: string, _args: readonly string[], opts: SpawnOptions) => {
    const fake = createFakeChild(undefined);
    captured.opts = opts;
    captured.child = fake.child;
    captured.directKills = fake.directKills;
    return fake.child;
  }) as unknown as typeof spawn;

  const runner = createCliGitRunner({ spawnFn, timeoutMs: 20 });
  const result = await runner.exec('/workspace', ['status']);
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.code, 'timeout');
  assert.equal(captured.opts?.detached, process.platform !== 'win32');
  assert.equal('signal' in (captured.opts ?? {}), false);
  assert.deepEqual(captured.directKills, ['SIGTERM']);
});

test('createCliGitRunner kills child on stdout cap overflow', async () => {
  const fake = createFakeChild(undefined);
  const spawnFn = (() => fake.child) as unknown as typeof spawn;

  const runner = createCliGitRunner({ spawnFn, timeoutMs: 0, maxBytes: 4 });
  const pending = runner.exec('/workspace', ['log']);
  fake.child.stdout?.emit('data', Buffer.from('12345'));
  const result = await pending;
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.code, 'cap');
  assert.deepEqual(fake.directKills, ['SIGTERM']);
});

test('isProcessAlive handles EPERM, zombies, and invalid pids', () => {
  assert.equal(
    isProcessAlive(123, {
      kill: () => {
        const err = Object.assign(new Error('EPERM'), { code: 'EPERM' });
        throw err;
      },
      platform: 'linux',
    }),
    true,
  );
  assert.equal(
    isProcessAlive(123, {
      kill: () => {
        const err = Object.assign(new Error('ESRCH'), { code: 'ESRCH' });
        throw err;
      },
      platform: 'linux',
    }),
    false,
  );
  assert.equal(
    isProcessAlive(123, {
      kill: () => undefined,
      platform: 'linux',
      readProcStat: () => '123 (zombie) Z 1 1 1',
    }),
    false,
  );
  assert.equal(
    isProcessAlive(123, {
      kill: () => undefined,
      platform: 'linux',
      readProcStat: () => '123 (running) R 1 1 1',
    }),
    true,
  );
  assert.equal(isProcessAlive(0), false);
  assert.equal(isProcessAlive(-5), false);
  assert.equal(isProcessAlive(1.5), false);
  assert.equal(isProcessAlive(Number.MAX_SAFE_INTEGER + 1), false);
});
