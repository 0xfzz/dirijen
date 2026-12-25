/**
 * Tiny typed in-process signal used by cross-tree shell signals.
 *
 * Extracted from `lib/shell-signals.ts` so emit/iterate-snapshot/subscribe/
 * unsubscribe behavior can be modeled without browser events. Backed by the
 * shared observable event bus (Set-style dedupe, snapshot fan-out, isolated
 * listener failures).
 */
import { createEventBus } from '@dirijen/web-sdk';

type Listener<T> = (value: T) => void;

export interface TypedSignal<T> {
  emit(value: T): void;
  subscribe(listener: Listener<T>): () => void;
}

export function createTypedSignal<T>(): TypedSignal<T> {
  const bus = createEventBus<T>({ dedupe: true });
  return {
    emit(value: T): void {
      bus.publish(value);
    },
    subscribe(listener: Listener<T>): () => void {
      return bus.subscribe(listener);
    },
  };
}
