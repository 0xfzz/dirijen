import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createCtx } from '@dirijen/platform';
import type { ByteStream, Child } from '@dirijen/protocol/adapter';
import { runAcp } from '../src/transport.ts';

test('one-shot ACP setup timeout stops the child and releases its stream', async (t) => {
  let releaseRead: () => void = () => {};
  const readFinished = new Promise<void>((resolve) => {
    releaseRead = resolve;
  });
  let releaseExit: (code: number) => void = () => {};
  const exited = new Promise<number>((resolve) => {
    releaseExit = resolve;
  });
  const lines: ByteStream = {
    async *[Symbol.asyncIterator]() {
      await readFinished;
      yield* [];
    },
  };
  let stopCount = 0;
  const requests: string[] = [];
  const child: Child = {
    pid: 1,
    stdout: lines,
    stderr: lines,
    exited,
    write: (data) => {
      requests.push(data);
      return true;
    },
    end: () => {},
    kill: () => {},
    stop: async () => {
      stopCount += 1;
      releaseRead();
      releaseExit(0);
      return 0;
    },
  };
  const ctx = {
    ...createCtx({ quiet: true }),
    spawn: () => child,
    lines: async function* () {
      await readFinished;
      yield* [];
    },
  };
  t.after(() => child.stop());
  const started = Date.now();
  await assert.rejects(async () => {
    for await (const _event of runAcp(ctx, {
      sessionId: 'setup-timeout',
      cwd: '/workspace',
      prompt: 'wait for setup',
      argv: ['node', 'silent-agent.mjs'],
      attention: { canAsk: false, interactive: false, onNoAnswer: 'deny' },
      setupTimeoutMs: 15,
    })) {
      // Setup must reject before a prompt event can be produced.
    }
  }, /did not answer in time/);
  assert.ok(Date.now() - started < 1000, 'configured deadline bound setup promptly');
  assert.equal(requests.length, 1);
  assert.match(requests[0] ?? '', /initialize/);
  assert.equal(stopCount, 1);
});
