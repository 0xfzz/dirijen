/**
 * Wake-based single-consumer async event queue.
 *
 * Replaces busy-polling (`setTimeout(..., 2)`) and duplicated queue/wake/emit
 * loops across ACP and T2 RPC adapters.
 */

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
  let waiter: (() => void) | null = null;
  let closed = false;
  let hasFailed = false;
  let failure: unknown;

  const notify = (): void => {
    const resume = waiter;
    waiter = null;
    resume?.();
  };

  const wait = async (signal?: AbortSignal): Promise<void> => {
    if (items.length > 0 || closed || hasFailed || signal?.aborted) return;
    await new Promise<void>((resolve) => {
      const done = (): void => {
        if (waiter === done) waiter = null;
        signal?.removeEventListener('abort', done);
        resolve();
      };
      waiter = done;
      signal?.addEventListener('abort', done, { once: true });
    });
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
