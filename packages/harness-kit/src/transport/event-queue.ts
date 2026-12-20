/**
 * Wake-based single-consumer async event queue.
 *
 * Replaces busy-polling (`setTimeout(..., 2)`) and duplicated queue/wake/emit
 * loops across ACP and T2 RPC adapters. Waiters are Effect `Deferred`s whose
 * AbortSignal bridges are removed on wake, close, fail, or abort.
 */

import { Deferred, Effect } from 'effect';

export interface EventQueue<T> {
  /** Enqueue an item and wake any pending waiter. Ignored once closed or failed. */
  push(item: T): void;
  /** Synchronously dequeue the next buffered item, if any. */
  shift(): T | undefined;
  /** The next buffered item, without dequeueing it — or `undefined` when empty. */
  peek(): T | undefined;
  /**
   * Wait until at least one item is buffered, `wake()` / `close()` / `fail()` is
   * called, or `signal` aborts.
   */
  wait(signal?: AbortSignal): Promise<void>;
  /**
   * Dequeue the next item, waiting until one arrives. Returns `undefined` once
   * closed and drained, or rejects with the error passed to `fail()` once drained.
   */
  next(): Promise<T | undefined>;
  /** Wake the current waiter without pushing an item or closing the queue. */
  wake(): void;
  /** Mark the queue as closed (no more items accepted) and wake any waiter. */
  close(): void;
  /** Mark the queue as failed (drains buffered items first, then rejects) and wake any waiter. */
  fail(error: unknown): void;
  readonly closed: boolean;
  readonly size: number;
}

export function createEventQueue<T>(): EventQueue<T> {
  const items: T[] = [];
  let waiter: Deferred.Deferred<void> | null = null;
  let closed = false;
  let hasFailed = false;
  let failure: unknown;

  const notify = (): void => {
    const resume = waiter;
    waiter = null;
    if (resume) Deferred.doneUnsafe(resume, Effect.void);
  };

  const wait = (signal?: AbortSignal): Promise<void> => {
    if (items.length > 0 || closed || hasFailed || signal?.aborted) return Promise.resolve();
    const deferred = Deferred.makeUnsafe<void>();
    waiter = deferred;

    let program: Effect.Effect<void> = Deferred.await(deferred);
    if (signal !== undefined) {
      program = Effect.raceFirst(
        program,
        Effect.callback<void>((resume) => {
          if (signal.aborted) {
            resume(Effect.void);
            return Effect.void;
          }
          const onAbort = (): void => {
            resume(Effect.void);
          };
          signal.addEventListener('abort', onAbort, { once: true });
          return Effect.sync(() => signal.removeEventListener('abort', onAbort));
        }),
      );
    }
    return Effect.runPromise(
      program.pipe(
        Effect.ensuring(
          Effect.sync(() => {
            if (waiter === deferred) waiter = null;
          }),
        ),
      ),
    );
  };

  return {
    push(item) {
      if (closed || hasFailed) return;
      items.push(item);
      notify();
    },

    shift() {
      return items.shift();
    },

    peek() {
      return items[0];
    },

    wait,

    async next() {
      for (;;) {
        const item = items.shift();
        if (item !== undefined) return item;
        if (hasFailed) throw failure;
        if (closed) return undefined;
        await wait();
      }
    },

    wake: notify,

    close() {
      if (closed) return;
      closed = true;
      notify();
    },

    fail(error) {
      if (closed || hasFailed) return;
      hasFailed = true;
      failure = error;
      notify();
    },

    get closed() {
      return closed;
    },

    get size() {
      return items.length;
    },
  };
}
