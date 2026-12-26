/**
 * Small AsyncLocalStorage binding for hosts that need async re-entrancy
 * context (for example plugin agent-tool recursive dispatch guards). Kept in
 * the platform binding so domain/web packages never import `node:async_hooks`.
 */
import { AsyncLocalStorage } from 'node:async_hooks';

export interface AsyncContextStore<T> {
  run<R>(value: T, fn: () => R): R;
  getStore(): T | undefined;
}

export function createAsyncContextStore<T>(): AsyncContextStore<T> {
  const storage = new AsyncLocalStorage<T>();
  return {
    run: (value, fn) => storage.run(value, fn),
    getStore: () => storage.getStore(),
  };
}
