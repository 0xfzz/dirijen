/**
 * Codex request deadlines and per-native-turn ownership regression tests.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import type { ByteStream, Child, RunOptions } from '@dirijen/protocol/adapter';
import { connect, openThread } from '../src/app-server-session.ts';
import { readCodexHistory } from '../src/codex-history.ts';
import { createFakeCtx } from './fake-ctx.ts';

const pendingStream = (): ByteStream => {
  let release: ((result: IteratorResult<string>) => void) | undefined;
  return {
    [Symbol.asyncIterator]() {
      return {
        next: () => new Promise<IteratorResult<string>>((resolve) => (release = resolve)),
        return: async () => {
          release?.({ done: true, value: undefined });
          return { done: true, value: undefined };
        },
      };
    },
  };
};

function hangingChild(onStop = () => {}): Child {
  return {
    pid: 1,
    stdout: pendingStream(),
    stderr: pendingStream(),
    exited: new Promise(() => {}),
    write: () => true,
    end: () => {},
    kill: () => {},
    stop: async () => {
      onStop();
      return 0;
    },
  };
}

async function flushTransport(): Promise<void> {
  for (let index = 0; index < 20; index += 1) await Promise.resolve();
  await new Promise((resolve) => setImmediate(resolve));
}

test('an unresponsive connection setup rejects and closes its child', async () => {
  let stops = 0;
  const ctx = createFakeCtx({ spawn: () => hangingChild(() => (stops += 1)) });
  await assert.rejects(connect(ctx, ['synthetic'], undefined, undefined, { requestTimeoutMs: 10 }), {
    code: 'INVALID_STATE',
    message: /initialize: no response within 10ms/,
  });
  assert.equal(stops, 1);
});

test('a native-history read failure has a bound and preserves its operation identity', async () => {
  const { child } = scriptedChild((record, respond) => {
    if (record['method'] === 'initialize') respond({ result: {} });
  });
  const ctx = createFakeCtx({ spawn: () => child });
  await assert.rejects(
    readCodexHistory(ctx, ['synthetic'], {
      nativeId: 'native-thread',
      cwd: '/workspace',
      requestTimeoutMs: 10,
    }),
    { code: 'INVALID_STATE', message: /thread\/read: no response within 10ms/ },
  );
});

function scriptedChild(
  handler: (record: Record<string, unknown>, respond: (body: Record<string, unknown>) => void) => void,
): { child: Child; records: Array<Record<string, unknown>>; notify: (message: unknown) => void } {
  const records: Array<Record<string, unknown>> = [];
  const output: string[] = [];
  const waiters: Array<(value: IteratorResult<string>) => void> = [];
  const push = (data: unknown): void => {
    const line = `${JSON.stringify(data)}\n`;
    const waiter = waiters.shift();
    if (waiter !== undefined) waiter({ done: false, value: line });
    else output.push(line);
  };
  const stdout: ByteStream = {
    [Symbol.asyncIterator]() {
      return {
        async next(): Promise<IteratorResult<string>> {
          const line = output.shift();
          if (line !== undefined) return { done: false, value: line };
          return new Promise((resolve) => waiters.push(resolve));
        },
        async return(): Promise<IteratorResult<string>> {
          for (const waiter of waiters.splice(0)) waiter({ done: true, value: undefined });
          return { done: true, value: undefined };
        },
      };
    },
  };
  const child: Child = {
    pid: 1,
    stdout,
    stderr: pendingStream(),
    exited: new Promise(() => {}),
    write: (raw) => {
      const record = JSON.parse(raw) as Record<string, unknown>;
      records.push(record);
      handler(record, (body) => push({ id: record['id'], ...body }));
      return true;
    },
    end: () => {},
    kill: () => {},
    stop: async () => 0,
  };
  return {
    child,
    records,
    notify: (message) => push(message),
  };
}

function turnOptions(prompt: string): RunOptions {
  return {
    sessionId: 'synthetic',
    cwd: '/workspace',
    prompt,
    attention: { canAsk: false, interactive: false, onNoAnswer: 'deny' },
  };
}

test('a replacement consumer cannot overwrite the live owner or accept its stale completion', async () => {
  let nextTurn = 0;
  const { child, records, notify } = scriptedChild((record, respond) => {
    switch (record['method']) {
      case 'initialize':
        respond({ result: {} });
        break;
      case 'thread/start':
        respond({ result: { thread: { id: 'thread-1' } } });
        break;
      case 'turn/start':
        nextTurn += 1;
        respond({ result: { turn: { id: `native-turn-${nextTurn}` } } });
        break;
      case 'turn/interrupt':
        respond({ result: {} });
        break;
      default:
        respond({ result: {} });
        break;
    }
  });
  const ctx = createFakeCtx({ spawn: () => child });
  const session = await openThread(ctx, ['synthetic'], { sessionId: 'synthetic', cwd: '/workspace' });
  try {
    const first = session.send(turnOptions('first'))[Symbol.asyncIterator]();
    assert.equal((await first.next()).value?.type, 'session.started');
    const overlapping = session.send(turnOptions('overlapping'))[Symbol.asyncIterator]();
    await assert.rejects(overlapping.next(), {
      code: 'INVALID_STATE',
      message: /another turn is already running/,
    });
    assert.equal(records.filter((record) => record['method'] === 'turn/start').length, 1);
    await first.return?.();
    assert.equal(records.filter((record) => record['method'] === 'turn/interrupt').length, 1);

    const replacement = session.send(turnOptions('replacement'))[Symbol.asyncIterator]();
    const next = replacement.next();
    await flushTransport();
    notify({
      method: 'turn/completed',
      params: { threadId: 'thread-1', turn: { id: 'native-turn-1', status: 'completed' } },
    });
    await flushTransport();
    const afterStale = await Promise.race([
      next.then((result) => result.value?.type ?? 'finished'),
      Promise.resolve('still waiting'),
    ]);
    assert.equal(afterStale, 'still waiting');
    notify({
      method: 'turn/completed',
      params: { threadId: 'thread-1', turn: { id: 'native-turn-2', status: 'completed' } },
    });
    assert.equal((await next).value?.type, 'turn.completed');
  } finally {
    await session.close();
  }
});
