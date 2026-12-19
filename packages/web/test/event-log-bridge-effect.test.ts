/**
 * Event log bridge lifecycle: the subscription is a scoped fiber that closes
 * its iterator on dispose and bounds attention hook dispatches.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LogBuffer } from '../src/server/log-buffer.ts';
import { attachEventLogBridge } from '../src/server/routes/events.ts';

const waitFor = async (predicate: () => boolean, timeoutMs = 1000): Promise<void> => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error('condition not reached before timeout');
};

test('attachEventLogBridge logs events and cancels its iterator on dispose', async () => {
  const log = new LogBuffer();
  let returned = false;
  let delivered = false;
  const item = {
    stream: 'agent',
    seq: 1,
    at: Date.now(),
    sessionId: 's-1',
    adapterId: 'a-1',
    parentSessionId: null,
    event: { type: 'error', message: 'bridge boom' },
  } as never;

  const iterator: AsyncIterator<unknown> = {
    next: () => {
      if (!delivered) {
        delivered = true;
        return Promise.resolve({ done: false, value: item });
      }
      return new Promise(() => {});
    },
    return: () => {
      returned = true;
      return Promise.resolve({ done: true, value: undefined });
    },
  };
  const dirijen = {
    events: { subscribe: () => ({ [Symbol.asyncIterator]: () => iterator }) },
  } as never;

  const dispose = attachEventLogBridge(dirijen, log);
  await waitFor(() => log.list().some((entry) => entry.message.includes('bridge boom')));
  await dispose();
  assert.equal(returned, true);
});

test('attachEventLogBridge bounds attention hook dispatch and logs the timeout', async () => {
  const log = new LogBuffer();
  const item = {
    stream: 'agent',
    seq: 1,
    at: Date.now(),
    sessionId: 's-1',
    adapterId: 'a-1',
    parentSessionId: null,
    event: { type: 'permission.request', request: { id: 'att-1' } },
  } as never;
  let delivered = false;
  const iterator: AsyncIterator<unknown> = {
    next: () => {
      if (!delivered) {
        delivered = true;
        return Promise.resolve({ done: false, value: item });
      }
      return new Promise(() => {});
    },
    return: () => Promise.resolve({ done: true, value: undefined }),
  };
  const dirijen = {
    events: { subscribe: () => ({ [Symbol.asyncIterator]: () => iterator }) },
  } as never;
  const hooks = {
    run: () => new Promise(() => {}),
  } as never;

  const dispose = attachEventLogBridge(dirijen, log, hooks, { hookTimeoutMs: 20 });
  try {
    await waitFor(() =>
      log.list().some((entry) => entry.message.includes('attention.onRequest hook failed')),
    );
    const failure = log.list().find((entry) => entry.message.includes('attention.onRequest hook failed'));
    assert.match(String(failure?.data?.['cause']), /timed out after 20ms/);
  } finally {
    await dispose();
  }
});
