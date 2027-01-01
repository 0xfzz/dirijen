/** Single-consumer FIFO with indefinite waits and bounded admission. */
import * as Deferred from 'effect/Deferred';
import * as Effect from 'effect/Effect';

const DEFAULT_MAX_ITEMS = 1_024;

export interface EventQueueOptions {
  /** Reject new items above this limit. Must be a positive integer. */
  readonly maxItems?: number;
}

function queueLimit(options: EventQueueOptions | undefined): number {
  if (options?.maxItems === undefined) return DEFAULT_MAX_ITEMS;
  if (!Number.isSafeInteger(options.maxItems) || (options.maxItems ?? 0) < 1) {
    throw new RangeError('maxItems must be a positive integer');
  }
  return options.maxItems;
}

export interface EventQueue<T> {
  push(item: T): void;
  shift(): T | undefined;
  peek(): T | undefined;
  wait(signal?: AbortSignal): Promise<void>;
  next(): Promise<T | undefined>;
  wake(): void;
  close(): void;
  fail(error: unknown): void;
  readonly closed: boolean;
  readonly size: number;
}

export function createEventQueue<T>(options?: EventQueueOptions): EventQueue<T> {
  const maxItems = queueLimit(options);
  const items: T[] = [];
  let head = 0;
  let waiter: Deferred.Deferred<void> | null = null;
  let closed = false;
  let hasFailed = false;
  let failure: unknown;

  const dequeue = (): T | undefined => {
    if (head >= items.length) return undefined;
    const item = items[head];
    head += 1;
    // Amortized FIFO without an O(n) Array.shift() for every burst item.
    if (head >= 64 && head * 2 >= items.length) {
      items.splice(0, head);
      head = 0;
    }
    return item;
  };
  const notify = (): void => {
    const resume = waiter;
    waiter = null;
    if (resume) Deferred.doneUnsafe(resume, Effect.void);
  };
  const fail = (error: unknown): void => {
    if (closed || hasFailed) return;
    hasFailed = true;
    failure = error;
    notify();
  };
  const wait = (signal?: AbortSignal): Promise<void> => {
    if (head < items.length || closed || hasFailed || signal?.aborted) return Promise.resolve();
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
      if (items.length - head >= maxItems) {
        fail(new Error(`event queue exceeded ${maxItems} buffered items; new input was rejected`));
        return;
      }
      items.push(item);
      notify();
    },
    shift: dequeue,
    peek: () => items[head],
    wait,
    async next() {
      for (;;) {
        const item = dequeue();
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
    fail,
    get closed() {
      return closed;
    },
    get size() {
      return items.length - head;
    },
  };
}
