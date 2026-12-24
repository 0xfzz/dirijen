/**
 * Tiny typed in-process signal used by cross-tree shell signals.
 *
 * Extracted from `lib/shell-signals.ts` so emit/iterate-snapshot/subscribe/
 * unsubscribe behavior can be modeled without browser events.
 */
type Listener<T> = (value: T) => void;

export interface TypedSignal<T> {
  emit(value: T): void;
  subscribe(listener: Listener<T>): () => void;
}

export function createTypedSignal<T>(): TypedSignal<T> {
  const listeners = new Set<Listener<T>>();
  return {
    emit(value: T): void {
      // Snapshot so a listener unsubscribing during delivery cannot skip peers.
      for (const listener of [...listeners]) listener(value);
    },
    subscribe(listener: Listener<T>): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
