/**
 * Pi startup deadlines and interrupt-before-prompt ownership boundaries.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import type { ByteStream, Child } from '@dirijen/protocol/adapter';
import { createPiAdapter } from '../src/index.ts';
import { openPiSession } from '../src/pi-session.ts';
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

test('an unresponsive setup request rejects and closes its child', async () => {
  let stops = 0;
  const child: Child = {
    pid: 1,
    stdout: pendingStream(),
    stderr: pendingStream(),
    exited: new Promise(() => {}),
    write: () => true,
    end: () => {},
    kill: () => {},
    stop: async () => {
      stops += 1;
      return 0;
    },
  };
  const ctx = createFakeCtx({ spawn: () => child });
  await assert.rejects(
    openPiSession(ctx, ['synthetic'], { sessionId: 'synthetic', cwd: '/workspace' }, { setupRequestMs: 10 }),
    { code: 'INVALID_STATE', message: /get_state: no response within 10ms/ },
  );
  assert.equal(stops, 1);
});

test('interrupt after the visible prefix cancels before any prompt is written', async () => {
  const records: Array<Record<string, unknown>> = [];
  const output: string[] = [];
  const waiters: Array<(value: IteratorResult<string>) => void> = [];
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
  const push = (data: unknown): void => {
    const line = `${JSON.stringify(data)}\n`;
    const waiter = waiters.shift();
    if (waiter !== undefined) waiter({ done: false, value: line });
    else output.push(line);
  };
  const child: Child = {
    pid: 1,
    stdout,
    stderr: pendingStream(),
    exited: new Promise(() => {}),
    write: (raw) => {
      const record = JSON.parse(raw) as Record<string, unknown>;
      records.push(record);
      const type = record['type'];
      const id = record['id'];
      if (type === 'get_state') {
        push({ type: 'response', id, success: true, data: { sessionId: 'native-1', isStreaming: false } });
      } else if (type === 'get_available_models') {
        push({ type: 'response', id, success: true, data: { models: [] } });
      } else if (type === 'get_available_thinking_levels') {
        push({ type: 'response', id, success: true, data: { levels: ['off'] } });
      } else if (type === 'get_commands') {
        push({ type: 'response', id, success: true, data: { commands: [] } });
      } else if (type === 'abort') {
        push({ type: 'response', id, success: true, data: {} });
      }
      return true;
    },
    end: () => {},
    kill: () => {},
    stop: async () => 0,
  };
  const adapter = createPiAdapter({
    argv: ['synthetic'],
    ctx: createFakeCtx({ spawn: () => child }),
  });
  const session = await adapter.openSession!({ sessionId: 'synthetic', cwd: '/workspace' });
  try {
    const iterator = session
      .send({
        sessionId: 'synthetic',
        cwd: '/workspace',
        prompt: 'must not be dispatched',
        attention: { canAsk: false, interactive: false, onNoAnswer: 'deny' },
      })
      [Symbol.asyncIterator]();
    const first = await iterator.next();
    assert.equal(first.value?.type, 'session.started');
    await session.interrupt?.();
    const rest: unknown[] = [];
    for (;;) {
      const next = await iterator.next();
      if (next.done) break;
      rest.push(next.value);
    }
    assert.deepEqual(rest.at(-1), { type: 'turn.completed', stopReason: 'cancelled' });
    assert.equal(
      records.some((record) => record['type'] === 'prompt'),
      false,
    );
    await assert.rejects(session.steer!('stale'), /no turn is running to steer/);
  } finally {
    await session.close();
  }
});
