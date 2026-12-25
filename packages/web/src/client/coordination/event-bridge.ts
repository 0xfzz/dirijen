/**
 * One event/connection bridge per app event hub for coordination views.
 *
 * The bridge owns the single plugin-event subscription and reconnect detector,
 * and a keyed debounce scheduler so run stores and the lineage store share one
 * reconnect/debounce path instead of each maintaining their own SSE plumbing.
 */

import type { PluginStreamItem, StreamItem } from '@dirijen/web-sdk';
import { COORD_REFRESH_DEBOUNCE_MS, COORDINATION_PLUGIN_ID } from './constants.ts';

export interface CoordinationEventSource {
  subscribe(listener: (item: StreamItem) => void): () => void;
  status(): { readonly connected: boolean };
  observeStatus(listener: () => void): () => void;
}

export interface CoordinationBridgeTimers {
  setTimeout(callback: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export interface CoordinationEventBridgeOptions {
  readonly events: CoordinationEventSource;
  readonly debounceMs?: number;
  readonly timers?: CoordinationBridgeTimers;
}

const DEFAULT_TIMERS: CoordinationBridgeTimers = {
  setTimeout: (callback, ms) => globalThis.setTimeout(callback, ms),
  clearTimeout: (handle) => globalThis.clearTimeout(handle as ReturnType<typeof setTimeout>),
};

export interface ConnectedCoordinationRunStore {
  handlePluginEvent(item: PluginStreamItem): void;
  refreshNow(): Promise<void>;
}

export class CoordinationEventBridge {
  readonly #events: CoordinationEventSource;
  readonly #debounceMs: number;
  readonly #timers: CoordinationBridgeTimers;
  readonly #pluginListeners = new Set<(item: PluginStreamItem) => void>();
  readonly #reconnectListeners = new Set<() => void>();
  readonly #debounceTimers = new Map<string, unknown>();
  #refs = 0;
  #unsubscribeEvents: (() => void) | null = null;
  #unsubscribeStatus: (() => void) | null = null;
  #wasConnected = false;

  constructor(options: CoordinationEventBridgeOptions) {
    this.#events = options.events;
    this.#debounceMs = options.debounceMs ?? COORD_REFRESH_DEBOUNCE_MS;
    this.#timers = options.timers ?? DEFAULT_TIMERS;
  }

  /** Retain the shared event subscription; the first reference attaches once, the last detaches. */
  retain(): () => void {
    this.#refs += 1;
    if (this.#refs === 1) this.#attach();
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.#refs -= 1;
      if (this.#refs <= 0) {
        this.#refs = 0;
        this.#detach();
      }
    };
  }

  subscribePluginEvents(listener: (item: PluginStreamItem) => void): () => void {
    this.#pluginListeners.add(listener);
    return () => {
      this.#pluginListeners.delete(listener);
    };
  }

  subscribeReconnect(listener: () => void): () => void {
    this.#reconnectListeners.add(listener);
    return () => {
      this.#reconnectListeners.delete(listener);
    };
  }

  /** Schedule one debounced callback per key; newer events replace the pending timer. */
  scheduleDebounced(key: string, callback: () => void): void {
    const existing = this.#debounceTimers.get(key);
    if (existing !== undefined) this.#timers.clearTimeout(existing);
    const handle = this.#timers.setTimeout(() => {
      this.#debounceTimers.delete(key);
      callback();
    }, this.#debounceMs);
    this.#debounceTimers.set(key, handle);
  }

  cancelDebounced(key: string): void {
    const existing = this.#debounceTimers.get(key);
    if (existing === undefined) return;
    this.#timers.clearTimeout(existing);
    this.#debounceTimers.delete(key);
  }

  dispose(): void {
    this.#refs = 0;
    this.#detach();
    this.#pluginListeners.clear();
    this.#reconnectListeners.clear();
    this.#cancelAllDebounced();
  }

  #attach(): void {
    if (this.#unsubscribeEvents !== null) return;
    this.#wasConnected = this.#events.status().connected;
    this.#unsubscribeEvents = this.#events.subscribe((item: StreamItem) => {
      if (item.stream !== 'plugin' || item.pluginId !== COORDINATION_PLUGIN_ID) return;
      for (const listener of [...this.#pluginListeners]) listener(item);
    });
    this.#unsubscribeStatus = this.#events.observeStatus(() => {
      const connected = this.#events.status().connected;
      const reconnected = connected && !this.#wasConnected;
      this.#wasConnected = connected;
      if (!reconnected) return;
      for (const listener of [...this.#reconnectListeners]) listener();
    });
  }

  #detach(): void {
    this.#unsubscribeEvents?.();
    this.#unsubscribeEvents = null;
    this.#unsubscribeStatus?.();
    this.#unsubscribeStatus = null;
    this.#cancelAllDebounced();
  }

  #cancelAllDebounced(): void {
    for (const handle of this.#debounceTimers.values()) this.#timers.clearTimeout(handle);
    this.#debounceTimers.clear();
  }
}

export function createCoordinationEventBridge(
  options: CoordinationEventBridgeOptions,
): CoordinationEventBridge {
  return new CoordinationEventBridge(options);
}

const bridgesByEvents = new WeakMap<object, CoordinationEventBridge>();

/** Shared bridge for one event hub (one app client owns one hub). */
export function coordinationBridgeFor(events: CoordinationEventSource): CoordinationEventBridge {
  let bridge = bridgesByEvents.get(events as object);
  if (bridge === undefined) {
    bridge = new CoordinationEventBridge({ events });
    bridgesByEvents.set(events as object, bridge);
  }
  return bridge;
}

/** Connect a run store to the bridge's single plugin/reconnect path. */
export function connectCoordinationRunStore(
  store: ConnectedCoordinationRunStore,
  bridge: CoordinationEventBridge,
): () => void {
  const release = bridge.retain();
  const unsubscribeEvents = bridge.subscribePluginEvents((item) => {
    store.handlePluginEvent(item);
  });
  const unsubscribeReconnect = bridge.subscribeReconnect(() => {
    void store.refreshNow();
  });
  return () => {
    unsubscribeEvents();
    unsubscribeReconnect();
    release();
  };
}
