/**
 * Process identity: a recycled PID must not pass for the process that was recorded.
 */

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { test } from 'node:test';
import * as fc from 'fast-check';
import { isProcessAlive, parseProcStatStartTime, processStartId } from '../src/process.ts';

/** `/proc/<pid>/stat` with `start` as field 22 and an arbitrary `comm`. */
const statLine = (comm: string, start: number): string =>
  `42 (${comm}) S ${Array.from({ length: 18 }, (_, i) => i).join(' ')} ${start} 0 0`;

test('property: the start time is read from field 22 whatever the command name contains', async () => {
  await fc.assert(
    fc.property(fc.string(), fc.nat(), (comm, start) => {
      assert.equal(parseProcStatStartTime(statLine(comm, start)), String(start));
    }),
  );
  assert.equal(parseProcStatStartTime('garbage'), undefined);
  assert.equal(parseProcStatStartTime('1 (x) S'), undefined);
});

test('property: an identity matches only the same boot and start time', async () => {
  const identity = (boot: string, start: number) =>
    processStartId(42, {
      platform: 'linux',
      readFile: (path) => (path.endsWith('boot_id') ? `${boot}\n` : statLine('p', start)),
    });
  await fc.assert(
    fc.property(fc.uuid(), fc.uuid(), fc.nat(), fc.nat(), (bootA, bootB, a, b) => {
      assert.equal(identity(bootA, a) === identity(bootB, b), bootA === bootB && a === b);
    }),
  );
});

test('a PID with a different recorded identity is not alive; an unknown identity is not a mismatch', () => {
  const probe = { kill: () => true, platform: 'darwin' as const };
  assert.equal(isProcessAlive(42, { ...probe, startId: 'a', readStartId: () => 'a' }), true);
  assert.equal(isProcessAlive(42, { ...probe, startId: 'a', readStartId: () => 'b' }), false);
  assert.equal(isProcessAlive(42, { ...probe, startId: 'a', readStartId: () => undefined }), true);
  assert.equal(isProcessAlive(42, probe), true);
});

test('a real child has a stable identity until it exits', {
  skip: process.platform === 'win32',
}, async () => {
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
  await once(child, 'spawn');
  const pid = child.pid as number;
  const startId = processStartId(pid);
  assert.ok(startId);
  assert.equal(processStartId(pid), startId);
  assert.equal(isProcessAlive(pid, { startId }), true);
  assert.equal(isProcessAlive(pid, { startId: 'someone-else' }), false);
  child.kill('SIGKILL');
  await once(child, 'exit');
  assert.equal(isProcessAlive(pid, { startId }), false);
});
