/**
 * Per-instance observable store and event-bus primitives shared by host/client
 * runtime code. Deliberately free of module-level state: every call returns an
 * isolated instance that owns its snapshot, listeners, and version counter.
 *
 * Listener contracts:
 * - `subscribe` returns an idempotent unsubscribe closure.
 * - notifications iterate a snapshot of listeners so unsubscribing during a
 *   dispatch skips that listener and never breaks the remaining fan-out.
 * - one throwing listener is isolated and reported via `onListenerError`; it
 *   never prevents other listeners from running.
 * - `dedupe: true` binds each callback to one subscription (Set-style), matching
 *   the legacy listener stores; the default keeps one slot per subscribe call.
 * - `setSilent` updates snapshot/version without notifying (render-time sync).
 * - `dispose` is idempotent and clears listeners; disposed instances ignore
 *   further mutations, publishes, and subscriptions.
 */

export type Unsubscribe = () => void;

export type ObservableStoreListener<T> = (snapshot: T, version: number) => void;

export type EventBusListener<TEvent> = (event: TEvent, version: number) => void;

export interface ObservableListenerErrorInfo {
  /** Which primitive dispatched the failing listener. */
  readonly source: 'store' | 'bus';
  /** Zero-based index of the listener in this dispatch pass. */
  readonly listenerIndex: number;
  /** Instance version at the time of dispatch. */
  readonly version: number;
}

export type ObservableErrorReporter = (error: unknown, info: ObservableListenerErrorInfo) => void;

export interface ObservableStoreOptions<T> {
  /** Defaults to `Object.is`; return true to skip version bump and notification. */
  readonly equals?: ((previous: T, next: T) => boolean) | undefined;
  /** Called for listener throws; reporter failures are ignored too. */
  readonly onListenerError?: ObservableErrorReporter | undefined;
  /** Deduplicate repeated subscriptions of the same callback (Set-style). */
  readonly dedupe?: boolean | undefined;
}

export interface EventBusOptions {
  readonly onListenerError?: ObservableErrorReporter | undefined;
  /** Deduplicate repeated subscriptions of the same callback (Set-style). */
  readonly dedupe?: boolean | undefined;
}

export interface ObservableStore<T> {
  /** Current snapshot (React `useSyncExternalStore`-compatible). */
  getSnapshot(): T;
  /** Monotonic version incremented on every effective snapshot change. */
  getVersion(): number;
  readonly version: number;
  readonly disposed: boolean;
  listenerCount(): number;
  subscribe(listener: ObservableStoreListener<T>): Unsubscribe;
  /** Set a new value or compute one from the previous snapshot; returns whether it changed. */
  set(next: T | ((previous: T) => T)): boolean;
  /** Functional-update convenience alias for {@link set}. */
  update(updater: (previous: T) => T): boolean;
  /** Update snapshot/version without notifying listeners (render-time sync). */
  setSilent(next: T | ((previous: T) => T)): boolean;
  /** Remove all listeners and ignore future writes; idempotent. */
  dispose(): void;
}

export interface EventBus<TEvent> {
  /** Monotonic count of published events. */
  getVersion(): number;
  readonly version: number;
  readonly disposed: boolean;
  listenerCount(): number;
  subscribe(listener: EventBusListener<TEvent>): Unsubscribe;
  publish(event: TEvent): void;
  /** Remove all listeners and ignore future publishes; idempotent. */
  dispose(): void;
}

interface ListenerSlot<TArgs extends readonly unknown[]> {
  readonly callback: (...args: TArgs) => void;
  active: boolean;
}

interface ListenerRegistry<TArgs extends readonly unknown[]> {
  add(callback: (...args: TArgs) => void): Unsubscribe;
  notify(args: TArgs, onError: ((error: unknown, listenerIndex: number) => void) | undefined): void;
  clear(): void;
  size(): number;
}

function createListenerRegistry<TArgs extends readonly unknown[]>(dedupe: boolean): ListenerRegistry<TArgs> {
  const slots = new Set<ListenerSlot<TArgs>>();
  const byCallback = dedupe ? new Map<(...args: TArgs) => void, ListenerSlot<TArgs>>() : undefined;
  const remove = (slot: ListenerSlot<TArgs>): void => {
    if (!slot.active) return;
    slot.active = false;
    slots.delete(slot);
    if (byCallback?.get(slot.callback) === slot) byCallback.delete(slot.callback);
  };
  return {
    add(callback) {
      const existing = byCallback?.get(callback);
      if (existing !== undefined) return () => remove(existing);
      const slot: ListenerSlot<TArgs> = { callback, active: true };
      slots.add(slot);
      byCallback?.set(callback, slot);
      return () => remove(slot);
    },
    notify(args, onError) {
      const snapshot = [...slots];
      let index = 0;
      for (const slot of snapshot) {
        if (!slot.active) continue;
        const listenerIndex = index;
        index += 1;
        try {
          slot.callback(...args);
        } catch (error) {
          try {
            onError?.(error, listenerIndex);
          } catch {
            // The reporter is best-effort; a failing reporter must not break fan-out.
          }
        }
      }
    },
    clear() {
      for (const slot of slots) slot.active = false;
      slots.clear();
      byCallback?.clear();
    },
    size() {
      return slots.size;
    },
  };
}

function reportError(
  reporter: ObservableErrorReporter | undefined,
  source: 'store' | 'bus',
  error: unknown,
  listenerIndex: number,
  version: number,
): void {
  if (reporter === undefined) return;
  try {
    reporter(error, { source, listenerIndex, version });
  } catch {
    // Best-effort diagnostics only.
  }
}

export function createObservableStore<T>(
  initialValue: T,
  options: ObservableStoreOptions<T> = {},
): ObservableStore<T> {
  const equals = options.equals ?? Object.is;
  const listeners = createListenerRegistry<[T, number]>(options.dedupe ?? false);
  let current = initialValue;
  let version = 0;
  let disposed = false;

  const commit = (next: T | ((previous: T) => T), notify: boolean): boolean => {
    if (disposed) return false;
    const candidate = typeof next === 'function' ? (next as (previous: T) => T)(current) : next;
    if (equals(current, candidate)) return false;
    current = candidate;
    version += 1;
    if (notify) {
      listeners.notify([current, version], (error, listenerIndex) =>
        reportError(options.onListenerError, 'store', error, listenerIndex, version),
      );
    }
    return true;
  };

  const set: ObservableStore<T>['set'] = (next) => commit(next, true);

  const store: ObservableStore<T> = {
    getSnapshot: () => current,
    getVersion: () => version,
    get version() {
      return version;
    },
    get disposed() {
      return disposed;
    },
    listenerCount: () => listeners.size(),
    subscribe(listener) {
      if (disposed) return () => {};
      return listeners.add(listener);
    },
    set,
    update: (updater) => set(updater),
    setSilent: (next) => commit(next, false),
    dispose() {
      if (disposed) return;
      disposed = true;
      listeners.clear();
    },
  };
  return store;
}

export function createEventBus<TEvent>(options: EventBusOptions = {}): EventBus<TEvent> {
  const listeners = createListenerRegistry<[TEvent, number]>(options.dedupe ?? false);
  let version = 0;
  let disposed = false;

  return {
    getVersion: () => version,
    get version() {
      return version;
    },
    get disposed() {
      return disposed;
    },
    listenerCount: () => listeners.size(),
    subscribe(listener) {
      if (disposed) return () => {};
      return listeners.add(listener);
    },
    publish(event) {
      if (disposed) return;
      version += 1;
      listeners.notify([event, version], (error, listenerIndex) =>
        reportError(options.onListenerError, 'bus', error, listenerIndex, version),
      );
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      listeners.clear();
    },
  };
}
