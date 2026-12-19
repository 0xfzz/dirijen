/**
 * Process-tree hygiene: aborting a turn, or closing the runtime, must stop the
 * harness AND everything it spawned (shells, MCP servers, builds). A harness that
 * ignores SIGTERM is escalated to SIGKILL.
 */

import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createCtx } from '@dirijen/platform';
import type { AgentEvent } from '@dirijen/protocol/adapter';
import { runExec } from '../src/index.ts';

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

const waitFor = async (check: () => boolean | Promise<boolean>, ms = 3000): Promise<boolean> => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await check()) return true;
    await new Promise((r) => setTimeout(r, 20));
  }
  return check();
};

const readPid = async (file: string): Promise<number> => {
  let pid = 0;
  await waitFor(async () => {
    try {
      pid = Number((await readFile(file, 'utf8')).trim());
      return pid > 0;
    } catch {
      return false;
    }
  });
  return pid;
};

test('T1 — aborting a turn kills the grandchild, not just the harness', {
  skip: process.platform === 'win32',
}, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-tree-'));
  const pidFile = join(dir, 'grandchild.pid');
  const ctx = createCtx({ quiet: true });
  const abort = new AbortController();
  // The "harness" is a shell that backgrounds a long-lived grandchild, reports a
  // line, then waits forever.
  const script = `sleep 300 & echo $! > ${pidFile}; echo '{"x":1}'; wait`;
  let firstLine: () => void;
  const sawLine = new Promise<void>((r) => (firstLine = r));

  const run = (async () => {
    const events: AgentEvent[] = [];
    try {
      for await (const event of runExec(ctx, {
        argv: ['sh', '-c', script],
        cwd: dir,
        signal: abort.signal,
        mapLine: () => {
          firstLine();
          return [];
        },
      }))
        events.push(event);
    } catch {
      /* aborted */
    }
    return events;
  })();

  await sawLine;
  const grandchild = await readPid(pidFile);
  assert.ok(alive(grandchild), 'grandchild running before abort');

  abort.abort();
  await run;
  assert.ok(await waitFor(() => !alive(grandchild)), `grandchild ${grandchild} must be dead after abort`);
  await rm(dir, { recursive: true, force: true });
});

test('T2 — a harness that ignores SIGTERM is escalated to SIGKILL', {
  skip: process.platform === 'win32',
}, async () => {
  const ctx = createCtx({ quiet: true });
  const child = ctx.spawn('sh', ['-c', `trap '' TERM; echo ready; while :; do sleep 0.05; done`], {
    killGraceMs: 200,
  });
  for await (const line of ctx.lines(child.stdout)) if (line === 'ready') break;
  const started = Date.now();
  const code = await child.stop();
  assert.equal(code, -1, 'killed by signal');
  assert.ok(Date.now() - started < 2000, 'escalated after the grace period, not hung');
  assert.ok(!alive(child.pid!), 'leader is gone');
});

test('T3 — stop() is idempotent and fast when the child already exited', async () => {
  const ctx = createCtx({ quiet: true });
  const child = ctx.spawn('sh', ['-c', 'exit 3'], {});
  assert.equal(await child.exited, 3);
  const started = Date.now();
  assert.equal(await child.stop(), 3);
  assert.equal(await child.stop(), 3);
  assert.ok(Date.now() - started < 500);
});
