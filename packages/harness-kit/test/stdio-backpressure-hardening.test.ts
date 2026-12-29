import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createCtx } from '@dirijen/platform';
import type { Child } from '@dirijen/protocol/adapter';
import { createEventQueue } from '../src/transport/event-queue.ts';
import { startJsonRpcStdioTransport } from '../src/transport/json-rpc-stdio.ts';
import { spawnStdioProcess } from '../src/transport/stdio-process.ts';

const emptyStream = async function* (): AsyncIterableIterator<string> {
  yield* [];
};

function childWith(write: Child['write'], drain?: Child['drain']): Child {
  return {
    pid: 1,
    stdout: emptyStream(),
    stderr: emptyStream(),
    exited: new Promise(() => {}),
    write,
    ...(drain === undefined ? {} : { drain }),
    end() {},
    kill() {},
    async stop() {
      return 0;
    },
  };
}

test('bounded event queue rejects overflow and preserves buffered FIFO after head compaction', async () => {
  const queue = createEventQueue<number>({ maxItems: 2 });
  queue.push(1);
  queue.push(2);
  queue.push(3);
  assert.equal(queue.size, 2);
  assert.equal(await queue.next(), 1);
  assert.equal(await queue.next(), 2);
  await assert.rejects(queue.next(), /event queue exceeded 2/);
  assert.throws(() => createEventQueue({ maxItems: 0 }), /positive integer/);

  const again = createEventQueue<number>();
  for (let index = 0; index < 100; index += 1) again.push(index);
  for (let index = 0; index < 100; index += 1) assert.equal(again.shift(), index);
  assert.equal(again.size, 0);
});

test('stdio bounds JSON frames and waits for the child drain signal', async () => {
  let released!: () => void;
  const available = new Promise<void>((resolve) => {
    released = resolve;
  });
  const written: string[] = [];
  let drained = 0;
  const child = childWith(
    (text) => {
      written.push(text);
      return false;
    },
    () => {
      drained += 1;
      return available;
    },
  );
  const spawned = spawnStdioProcess(
    { ...createCtx({ quiet: true }), spawn: () => child },
    {
      argv: ['synthetic'],
      maxFrameBytes: 64,
    },
  );
  spawned.writeFrame({ text: 'accepted' });
  let settled = false;
  const drain = spawned.waitForDrain().then(() => {
    settled = true;
  });
  await Promise.resolve();
  assert.equal(settled, false);
  assert.equal(written.join(''), '{"text":"accepted"}\n');
  released();
  await drain;
  assert.equal(drained, 1);
  assert.throws(() => spawned.writeFrame('x'.repeat(70)), /stdio frame exceeds 64 UTF-8 bytes/);

  const withoutDrain = spawnStdioProcess(
    { ...createCtx({ quiet: true }), spawn: () => childWith(() => false) },
    { argv: ['synthetic'] },
  );
  withoutDrain.writeFrame({ accepted: false });
  await assert.rejects(withoutDrain.waitForDrain(), /without a drain signal/);
});

test('json-rpc drain failures reject the associated pending request and cleanup still runs', async (t) => {
  const child = childWith(
    () => false,
    async () => {
      throw new Error('synthetic write channel failure');
    },
  );
  const transport = startJsonRpcStdioTransport({
    ctx: { ...createCtx({ quiet: true }), spawn: () => child, lines: emptyStream },
    argv: ['synthetic'],
    label: 'bounded-rpc',
    onMessage() {},
  });
  t.after(() => transport.close().catch(() => undefined));
  await assert.rejects(transport.request('request-1', 'test-call', { input: 0 }), /stdin drain failed/);
  await transport.close().catch(() => undefined);
});
