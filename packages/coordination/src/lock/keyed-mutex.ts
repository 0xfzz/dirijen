/**
 * Keyed async mutex: serializes work per key while allowing different keys to
 * proceed concurrently. Rejections do not poison the chain for later callers.
 */

export type KeyedMutex<K = string> = <T>(key: K, fn: () => Promise<T>) => Promise<T>;

export function createKeyedMutex<K = string>(
  keyOf: (key: K) => string = (key) => String(key),
): KeyedMutex<K> {
  const locks = new Map<string, Promise<unknown>>();
  return async <T>(key: K, fn: () => Promise<T>): Promise<T> => {
    const normalized = keyOf(key);
    const prev = locks.get(normalized) ?? Promise.resolve();
    const next = prev.then(fn, fn);
    locks.set(normalized, next);
    try {
      return await next;
    } finally {
      if (locks.get(normalized) === next) {
        locks.delete(normalized);
      }
    }
  };
}
