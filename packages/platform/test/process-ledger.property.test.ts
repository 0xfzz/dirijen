/**
 * Process ledger: only trees that are provably ours, and provably orphaned, get
 * signalled — and a SIGKILLed host's harness tree really is reaped.
 */

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import * as fc from 'fast-check';
import {
  attachProcessLedger,
  createProcessLedger,
  killTrackedSpawns,
  shutdownSignals,
  trackSpawn,
} from '../src/process-ledger.ts';

const HOST = 100;
const CHILD = 200;

/** In-memory ledger world: `ids` is what each PID currently identifies as. */
function world() {
  const files = new Map<string, string>();
  const ids = new Map<number, string>();
  const killed: number[] = [];
  const fs = {
    mkdirSync: () => undefined,
    readdirSync: () => [...files.keys()].map((path) => path.slice('/ledger/'.length)),
    readFileSync: (path: string) => files.get(path) ?? '',
    writeFileSync: (path: string, data: string) => void files.set(path, data),
    rmSync: (path: string) => void files.delete(path),
  };
  const ledger = (ownPid: number) =>
    createProcessLedger('/ledger', {
      fs,
      ownPid,
      startIdOf: (pid) => ids.get(pid),
      isAlive: (pid, startId) => ids.get(pid) === startId,
      kill: (pid) => killed.push(pid),
    });
  return { files, ids, killed, ledger };
}

const bootTick = fc.tuple(fc.constantFrom('bootA', 'bootB'), fc.nat({ max: 3 })).map(([b, t]) => `${b}/${t}`);

test('property: a group is signalled only when its owner is gone and it is still ours', async () => {
  await fc.assert(
    fc.property(
      fc.boolean(),
      fc.option(bootTick, { nil: undefined }),
      fc.constantFrom('bootA', 'bootB'),
      (ownerAlive, childNow, currentBoot) => {
        const { files, ids, killed, ledger } = world();
        ids.set(HOST, 'bootA/1');
        ids.set(CHILD, 'bootA/2');
        ledger(HOST).record(CHILD);

        if (!ownerAlive) ids.delete(HOST);
        if (childNow === undefined) ids.delete(CHILD);
        else ids.set(CHILD, childNow);
        ids.set(300, `${currentBoot}/9`);
        ledger(300).reapOrphans();

        const stillOurs = childNow === 'bootA/2' || (childNow === undefined && currentBoot === 'bootA');
        assert.deepEqual(killed, !ownerAlive && stillOurs ? [-CHILD] : []);
        assert.equal(files.size, ownerAlive ? 1 : 0, 'records of dead owners are cleared');
      },
    ),
  );
});

test('a forged or corrupt record never signals everything', () => {
  const { files, ids, killed, ledger } = world();
  ids.set(1, 'bootA/1');
  files.set(
    '/ledger/a.json',
    JSON.stringify({ pid: 1, startId: 'bootA/1', owner: { pid: 9, startId: 'x' } }),
  );
  files.set('/ledger/b.json', '{not json');
  ledger(HOST).reapOrphans();
  assert.deepEqual(killed, []);
  assert.equal(files.size, 0);
});

test('a stale record cannot condemn the group that reused its pid', () => {
  const { files, ids, killed, ledger } = world();
  // Host A records a child, then dies along with it; the record stays behind.
  ids.set(HOST, 'bootA/1');
  ids.set(CHILD, 'bootA/2');
  ledger(HOST).record(CHILD);
  ids.delete(HOST);
  // A live host is handed the same pid, and its leader exits leaving descendants.
  ids.set(300, 'bootA/3');
  ids.set(CHILD, 'bootA/4');
  const release = ledger(300).record(CHILD);
  ids.delete(CHILD);
  release();

  ids.set(400, 'bootA/5');
  ledger(400).reapOrphans();
  assert.deepEqual(killed, []);
  assert.equal(files.size, 0);
});

test('releasing on exit removes the record; an unidentifiable child is not recorded', () => {
  const { files, ids, ledger } = world();
  ids.set(HOST, 'bootA/1');
  ids.set(CHILD, 'bootA/2');
  const release = ledger(HOST).record(CHILD);
  assert.equal(files.size, 1);
  release();
  assert.equal(files.size, 0);
  ledger(HOST).record(999);
  assert.equal(files.size, 0);
});

test('a forced exit kills the group of every child still running, and no other', () => {
  const signalled: [number, NodeJS.Signals][] = [];
  const kill = (pid: number, signal: NodeJS.Signals) => signalled.push([pid, signal]);
  const running = trackSpawn(CHILD);
  const exited = trackSpawn(CHILD + 1);
  const bogus = trackSpawn(1); // kill(-1) would signal everything
  try {
    exited();
    assert.equal(killTrackedSpawns(kill, 'linux'), 1);
    assert.equal(killTrackedSpawns(kill, 'win32'), 1);
    assert.deepEqual(signalled, [
      [-CHILD, 'SIGKILL'],
      [CHILD, 'SIGKILL'],
    ]);
  } finally {
    running();
    bogus();
  }
  assert.equal(killTrackedSpawns(kill, 'linux'), 0);
});

test('SIGHUP is handled only when attached to a terminal', () => {
  assert.deepEqual(shutdownSignals(false), ['SIGINT', 'SIGTERM']);
  assert.deepEqual(shutdownSignals(true), ['SIGINT', 'SIGTERM', 'SIGHUP']);
});

const groupAlive = (pid: number): boolean => {
  try {
    process.kill(-pid, 0);
    return true;
  } catch {
    return false;
  }
};

test('the tree of a SIGKILLed host is reaped by the next one', {
  skip: process.platform !== 'linux',
}, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-ledger-'));
  const source = (name: string) => JSON.stringify(fileURLToPath(new URL(`../src/${name}`, import.meta.url)));
  // A host that spawns a "harness" with a grandchild, then waits to be killed.
  const script = `
    const { attachProcessLedger } = await import(${source('process-ledger.ts')});
    const { createCtx } = await import(${source('ctx.ts')});
    attachProcessLedger(${JSON.stringify(dir)});
    const child = createCtx({ quiet: true }).spawn('sh', ['-c', 'sleep 60 & wait'], { cwd: ${JSON.stringify(dir)} });
    process.stdout.write(String(child.pid) + '\\n');
    setInterval(() => {}, 1000);
  `;
  const host = spawn(process.execPath, ['-e', script], { stdio: ['ignore', 'pipe', 'inherit'] });
  let tree = 0;
  try {
    const [line] = (await once(host.stdout, 'data')) as [Buffer];
    tree = Number(line.toString().trim());
    assert.ok(tree > 1);
    host.kill('SIGKILL');
    await once(host, 'exit');
    assert.equal(groupAlive(tree), true, 'precondition: the harness tree outlives its host');

    const ledger = attachProcessLedger(dir);
    ledger.detach();
    assert.equal(ledger.reaped, 1);
    for (let attempt = 0; attempt < 200 && groupAlive(tree); attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.equal(groupAlive(tree), false);
    assert.deepEqual(await readdir(dir), []);
  } finally {
    if (tree > 1 && groupAlive(tree)) process.kill(-tree, 'SIGKILL');
    host.kill('SIGKILL');
    await rm(dir, { recursive: true, force: true });
  }
});
