/**
 * Effect lifecycle guarantees for the shared stdio transport: timed-out or
 * aborted requests leave no pending entry for a late response to settle.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createCtx } from '@dirijen/platform';
import type { AdapterCtx, ByteStream, Child } from '@dirijen/protocol/adapter';
import { Effect, Exit, Scope } from 'effect';
import { TestClock } from 'effect/testing';
import { createEventQueue, readLfLines, startJsonRpcStdioTransport } from '../src/index.ts';

const open = (): ByteStream => ({
  [Symbol.asyncIterator]() {
    return {
      next: () => new Promise<IteratorResult<string>>(() => {}),
      return: async () => ({ done: true as const, value: undefined }),
    };
  },
});

function ctxWithChild(overrides: Partial<Child> = {}): AdapterCtx {
  const base = createCtx({ quiet: true });
  const child: Child = {
    pid: undefined,
    stdout: open(),
    stderr: open(),
    exited: new Promise<number>(() => {}),
    write: () => true,
    end: () => {},
    kill: () => {},
    stop: async () => 0,
    ...overrides,
  };
  return { ...base, spawn: () => child, lines: readLfLines };
}

async function flushMicrotasks(rounds = 20): Promise<void> {
  for (let i = 0; i < rounds; i += 1) await Promise.resolve();
}

async function makeClock(): Promise<{ clock: TestClock.TestClock; close(): Promise<void> }> {
  const scope = Scope.makeUnsafe();
  const clock = await Effect.runPromise(TestClock.make().pipe(Scope.provide(scope)));
  return { clock, close: () => Effect.runPromise(Scope.close(scope, Exit.void)) };
}

test('json-rpc request timeout uses TestClock and removes the pending entry', async () => {
  const { clock, close: closeClock } = await makeClock();
  const transport = startJsonRpcStdioTransport({
    ctx: ctxWithChild(),
    argv: ['tool'],
    label: 'rpc',
    onMessage: () => {},
    clock,
  });
  try {
    const pending = transport.request('slow', 'slow-call', {}, { timeoutMs: 50 }).then(
      (value) => ({ ok: true as const, value }),
      (error: unknown) => ({ ok: false as const, error }),
    );
    await flushMicrotasks();
    await Effect.runPromise(clock.adjust(50));
    await flushMicrotasks();
    const result = await pending;
    assert.equal(result.ok, false);
    assert.match(String(result.error), /slow-call: no response within 50ms/);
    assert.equal(
      transport.resolvePending('slow', { late: true }),
      false,
      'late response cannot settle a timed-out request',
    );
  } finally {
    await transport.close();
    await closeClock();
  }
});

test('json-rpc request fails fast after child exit or stdout EOF, and close still stops the child', async () => {
  let stopCalls = 0;
  const exitedTransport = startJsonRpcStdioTransport({
    ctx: ctxWithChild({
      exited: Promise.resolve(7),
      stop: async () => {
        stopCalls += 1;
        return 7;
      },
    }),
    argv: ['tool'],
    label: 'rpc',
    onMessage: () => {},
  });
  try {
    await exitedTransport.exited;
    await flushMicrotasks();
    await assert.rejects(
      exitedTransport.request('late', 'late-call', {}),
      /late-call: rpc exited with code 7/,
    );
    await exitedTransport.close();
    assert.equal(stopCalls, 1, 'close still cleans up a child that already exited');
  } finally {
    await exitedTransport.close();
  }

  const eofTransport = startJsonRpcStdioTransport({
    ctx: ctxWithChild(),
    argv: ['tool'],
    label: 'eof-rpc',
    onMessage: () => {},
    lineReader: async function* () {
      yield* [];
    },
  });
  try {
    await new Promise((resolve) => setTimeout(resolve, 10));
    await assert.rejects(eofTransport.request('late', 'after-eof', {}), /after-eof: eof-rpc exited/);
  } finally {
    await eofTransport.close();
  }
});

test('json-rpc request abort removes the pending entry', async () => {
  const transport = startJsonRpcStdioTransport({
    ctx: ctxWithChild(),
    argv: ['tool'],
    label: 'rpc',
    onMessage: () => {},
  });
  try {
    const controller = new AbortController();
    const pending = transport.request('abort-me', 'abort-call', {}, { signal: controller.signal });
    controller.abort();
    await assert.rejects(pending, /abort-call: request was aborted/);
    assert.equal(transport.resolvePending('abort-me', { late: true }), false);
  } finally {
    await transport.close();
  }
});

test('json-rpc close rejects pending requests once and stops the child once', async () => {
  let stopCalls = 0;
  const transport = startJsonRpcStdioTransport({
    ctx: ctxWithChild({
      stop: async () => {
        stopCalls += 1;
        return 0;
      },
    }),
    argv: ['tool'],
    label: 'rpc',
    onMessage: () => {},
  });
  const pending = transport.request('pending', 'pending-call', {});
  const outcome = pending.then(
    (value) => ({ ok: true as const, value }),
    (error: unknown) => ({ ok: false as const, error }),
  );
  await transport.close();
  const result = await outcome;
  assert.equal(result.ok, false);
  assert.match(String(result.error), /pending-call: rpc closed/);
  assert.equal(stopCalls, 1);
  assert.equal(transport.resolvePending('pending', { late: true }), false);
});

test('json-rpc send failure removes the pending entry', async () => {
  const transport = startJsonRpcStdioTransport({
    ctx: ctxWithChild({
      write: () => {
        throw new Error('write failed');
      },
    }),
    argv: ['tool'],
    label: 'rpc',
    onMessage: () => {},
  });
  try {
    assert.throws(() => transport.request('send-fail', 'named-call', {}), /write failed/);
    assert.equal(transport.resolvePending('send-fail', { late: true }), false);
  } finally {
    await transport.close();
  }
});

test('json-rpc close cancels the graceful-exit wait under TestClock and stops the child once', async () => {
  const { clock, close: closeClock } = await makeClock();
  let stopCalls = 0;
  const transport = startJsonRpcStdioTransport({
    ctx: ctxWithChild({
      stop: async () => {
        stopCalls += 1;
        return 0;
      },
    }),
    argv: ['tool'],
    label: 'rpc',
    onMessage: () => {},
    gracefulExitMs: 1000,
    clock,
  });
  try {
    const closing = transport.close();
    await flushMicrotasks();
    assert.equal(stopCalls, 0, 'close waits for the graceful-exit grace period');
    await Effect.runPromise(clock.adjust(1000));
    await flushMicrotasks();
    await closing;
    assert.equal(stopCalls, 1);
    await transport.close();
    assert.equal(stopCalls, 1, 'repeat close is idempotent');
  } finally {
    await transport.close();
    await closeClock();
  }
});

test('a throwing onMessage handler does not tear down the reader or reject later frames', async () => {
  let delivered = 0;
  const seen: Array<Record<string, unknown>> = [];
  let transport: ReturnType<typeof startJsonRpcStdioTransport> | undefined;
  transport = startJsonRpcStdioTransport({
    ctx: ctxWithChild(),
    argv: ['tool'],
    label: 'handler-rpc',
    onMessage: (record) => {
      delivered += 1;
      seen.push(record);
      if (record['boom'] === true) throw new Error('handler boom');
      if (record['reply'] === true) transport?.resolvePending('k', { ok: true });
    },
    lineReader: async function* () {
      yield `${JSON.stringify({ boom: true })}\n`;
      yield `${JSON.stringify({ boom: true, again: true })}\n`;
      yield `${JSON.stringify({ reply: true })}\n`;
    },
  });
  try {
    const result = await transport.request<{ ok: boolean }>('k', 'handler-call', {});
    assert.deepEqual(result, { ok: true });
    assert.equal(delivered, 3, 'frames after a throwing handler still dispatch');
    assert.equal(seen[1]?.['again'], true);
  } finally {
    await transport.close();
  }
});

test('event queue wait removes its AbortSignal listener on every wake path', async () => {
  for (const action of ['push', 'wake', 'close', 'fail'] as const) {
    const listeners = new Set<unknown>();
    let removes = 0;
    const signal = {
      aborted: false,
      addEventListener(_type: string, listener: unknown) {
        listeners.add(listener);
      },
      removeEventListener(_type: string, listener: unknown) {
        removes += 1;
        listeners.delete(listener);
      },
    } as unknown as AbortSignal;
    const queue = createEventQueue<number>();
    const waiting = queue.wait(signal);
    if (action === 'push') queue.push(1);
    else if (action === 'wake') queue.wake();
    else if (action === 'close') queue.close();
    else queue.fail(new Error('boom'));
    await waiting;
    assert.equal(listeners.size, 0, `${action} removes the abort listener`);
    if (action === 'fail') await assert.rejects(queue.next(), /boom/);
    else if (action !== 'close') queue.close();
    assert.ok(removes >= 1, `${action} called removeEventListener`);
  }
});
