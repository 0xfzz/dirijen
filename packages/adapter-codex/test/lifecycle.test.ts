/**
 * Leak regressions: a failed `initialize` must not leave the app server running,
 * and an early-abandoned turn must clear its turn state.
 */
import assert from 'node:assert/strict';
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createCtx } from '@dirijen/core/adapter';
import { createCodexAppServer } from '../src/app-server.ts';
import { startRpc } from '../src/rpc.ts';

const isAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

async function waitDead(pid: number, ms = 3_000): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (!isAlive(pid)) return true;
    await new Promise((r) => setTimeout(r, 25));
  }
  return !isAlive(pid);
}

test('a failed initialize closes the spawned app server', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-codex-init-'));
  const bin = join(dir, 'stub.mjs');
  const pidFile = join(dir, 'pid');
  await writeFile(
    bin,
    `#!/usr/bin/env node
import { writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));
createInterface({ input: process.stdin }).on('line', (line) => {
  const m = JSON.parse(line);
  if (m.id !== undefined) process.stdout.write(JSON.stringify({ id: m.id, error: { code: -1, message: 'nope' } }) + '\\n');
});
`,
  );
  await chmod(bin, 0o755);
  try {
    const adapter = createCodexAppServer({ argv: [process.execPath, bin] });
    await assert.rejects(async () => adapter.openSession?.({ sessionId: 's', cwd: dir }));
    const { readFile } = await import('node:fs/promises');
    const pid = Number(await readFile(pidFile, 'utf8'));
    assert.ok(await waitDead(pid), 'app server process was leaked after initialize failure');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('AppServerOptions accepts injected CoreCtx', async () => {
  const base = createCtx({ quiet: true });
  let whichCalled = false;
  const customCtx = {
    ...base,
    async which(bin: string) {
      whichCalled = true;
      assert.equal(bin, 'codex');
      return null;
    },
  };
  const adapter = createCodexAppServer({ ctx: customCtx });
  const probed = await adapter.probe?.();
  assert.equal(whichCalled, true);
  assert.equal(probed?.installed, false);
});

test('startRpc preserves exact response id string instead of coercing with Number()', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-codex-rpc-id-'));
  const bin = join(dir, 'stub.mjs');
  await writeFile(
    bin,
    `#!/usr/bin/env node
import { createInterface } from 'node:readline';
createInterface({ input: process.stdin }).on('line', (line) => {
  const m = JSON.parse(line);
  if (m.id === 1) {
    // Non-canonical "01" must NOT coerce via Number("01") -> "1" and match request 1.
    process.stdout.write(JSON.stringify({ id: '01', result: { wrong: true } }) + '\\n');
    setTimeout(() => {
      process.stdout.write(JSON.stringify({ id: 1, result: { exact: true } }) + '\\n');
    }, 15);
  }
});
`,
  );
  await chmod(bin, 0o755);
  const rpc = startRpc(createCtx({ quiet: true }), [process.execPath, bin]);
  try {
    const res = await rpc.request<{ exact?: boolean; wrong?: boolean }>('ping');
    assert.deepEqual(res, { exact: true });
  } finally {
    await rpc.close();
    await rm(dir, { recursive: true, force: true });
  }
});
