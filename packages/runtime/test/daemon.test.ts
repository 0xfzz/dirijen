import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  createDirijen,
  createRuntimeDaemonClient,
  discoverRuntimeDaemon,
  isRuntimeDaemonAlive,
  readRuntimeDaemonDescriptor,
  readRuntimeDaemonToken,
  runtimeDaemonPath,
  runtimeDaemonTokenPath,
  startRuntimeDaemon,
} from '../src/index.ts';
import { fakeAdapter } from './helpers.ts';

async function withTempState(fn: (dir: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-daemon-test-'));
  try {
    await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test('runtime daemon enforces loopback bind, 0600 files, bearer auth, and survives client disconnect', () =>
  withTempState(async (dir) => {
    const dirijen = await createDirijen({ stateDir: dir, adapters: [fakeAdapter()] });
    let stopCalls = 0;
    const daemon = await startRuntimeDaemon({
      dirijen,
      stateDir: dir,
      cwd: '/workspace',
      onStopRequested: () => {
        stopCalls += 1;
      },
    });
    try {
      const tokenMode = (await stat(runtimeDaemonTokenPath(dir))).mode & 0o777;
      assert.equal(tokenMode, 0o600);
      assert.deepEqual(await readRuntimeDaemonDescriptor(dir), daemon.descriptor);
      assert.equal(await readRuntimeDaemonToken(dir), daemon.token);
      assert.equal(isRuntimeDaemonAlive(daemon.descriptor), true);
      assert.equal(
        isRuntimeDaemonAlive(daemon.descriptor, { readStartId: () => 'different-start-id' }),
        false,
      );

      // Missing and wrong bearer tokens fail closed with 401.
      const unauth = await fetch(`${daemon.descriptor.endpoint}/rpc`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ id: '1', method: 'ping' }),
      });
      assert.equal(unauth.status, 401);
      const badToken = createRuntimeDaemonClient({ descriptor: daemon.descriptor, token: 'wrong' });
      await assert.rejects(() => badToken.ping(), /HTTP 401/);

      // Non-loopback binds are refused.
      await assert.rejects(
        () => startRuntimeDaemon({ dirijen, stateDir: dir, host: '0.0.0.0' }),
        /loopback only/,
      );

      // First client creates a session, then disconnects.
      const client1 = await discoverRuntimeDaemon(dir);
      assert.ok(client1 !== null);
      assert.equal((await client1.ping()).ok, true);
      const created = await client1.createSession({
        adapterId: 'fake',
        cwd: '/workspace',
        title: 'persists-across-clients',
      });

      // Second freshly-discovered client observes the exact same live session.
      const client2 = await discoverRuntimeDaemon(dir);
      assert.ok(client2 !== null);
      const listed = await client2.listSessions();
      assert.ok(listed.some((s) => s.id === created.id && s.title === 'persists-across-clients'));
      assert.equal((await client2.status()).sessionCount, 1);
      assert.deepEqual(await client2.pendingAttention(created.id), []);

      await client2.stop();
      await new Promise((r) => setTimeout(r, 10));
      assert.equal(stopCalls, 1);
    } finally {
      await daemon.close();
      await dirijen.close();
    }

    assert.equal(await readRuntimeDaemonDescriptor(dir), null);
    assert.equal(await readRuntimeDaemonToken(dir), null);
  }));

test('daemon close does not unlink descriptor or token overwritten by another daemon', () =>
  withTempState(async (dir) => {
    const dirijen = await createDirijen({ stateDir: dir, adapters: [fakeAdapter()] });
    const daemon = await startRuntimeDaemon({ dirijen, stateDir: dir });
    try {
      const otherDesc = {
        ...daemon.descriptor,
        pid: daemon.descriptor.pid + 1,
        endpoint: 'http://127.0.0.1:9999',
      };
      await writeFile(runtimeDaemonPath(dir), JSON.stringify(otherDesc));
      await writeFile(runtimeDaemonTokenPath(dir), 'other-token\n');
    } finally {
      await daemon.close();
      await dirijen.close();
    }
    const keptDesc = JSON.parse(await readFile(runtimeDaemonPath(dir), 'utf8'));
    assert.equal(keptDesc.endpoint, 'http://127.0.0.1:9999');
    assert.equal((await readFile(runtimeDaemonTokenPath(dir), 'utf8')).trim(), 'other-token');
  }));
