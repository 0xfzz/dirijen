import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createEventQueue } from '../src/index.ts';

test('createEventQueue — wait wakes immediately when an item is pushed or wake() is called', async () => {
  const queue = createEventQueue<number>();
  assert.equal(queue.size, 0);
  assert.equal(queue.closed, false);

  const waiting = queue.wait();
  queueMicrotask(() => queue.push(42));
  await waiting;

  assert.equal(queue.size, 1);
  assert.equal(queue.shift(), 42);
  assert.equal(queue.shift(), undefined);

  const woken = queue.wait();
  queueMicrotask(() => queue.wake());
  await woken;
  assert.equal(queue.size, 0);
});

test('createEventQueue — wait respects AbortSignal without blocking', async () => {
  const queue = createEventQueue<string>();
  const ac = new AbortController();
  const waiting = queue.wait(ac.signal);
  ac.abort();
  await waiting;
  assert.equal(queue.size, 0);

  await queue.wait(AbortSignal.abort());
});

test('createEventQueue — next drains buffered items before returning undefined on close', async () => {
  const queue = createEventQueue<string>();
  queue.push('a');
  queue.push('b');
  queue.close();

  assert.equal(queue.closed, true);
  queue.push('ignored');

  assert.equal(await queue.next(), 'a');
  assert.equal(await queue.next(), 'b');
  assert.equal(await queue.next(), undefined);
});

test('createEventQueue — peek reads the next item without dequeueing it', () => {
  const queue = createEventQueue<string>();
  assert.equal(queue.peek(), undefined);
  queue.push('a');
  queue.push('b');
  assert.equal(queue.peek(), 'a');
  assert.equal(queue.size, 2);
  assert.equal(queue.shift(), 'a');
  assert.equal(queue.peek(), 'b');
  assert.equal(queue.shift(), 'b');
  assert.equal(queue.peek(), undefined);
});

test('createEventQueue — fail drains buffered items then rejects with the failure', async () => {
  const queue = createEventQueue<string>();
  queue.push('first');
  queue.fail(new Error('stream broke'));
  queue.push('ignored');

  assert.equal(await queue.next(), 'first');
  await assert.rejects(queue.next(), /stream broke/);
});
