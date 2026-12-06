import type { StreamItem } from '@dirijen/web-sdk';
import type { EventsApi } from '@dirijen/web-sdk/client';
import { useSyncExternalStore } from 'react';

/**
 * One SSE connection for the whole app, fanned out to whoever cares.
 *
 * The stream is opened with `backfill: false`: history comes from `messages()`
 * (core's projection), so replaying the event log into the UI as well would be a
 * second, subtly-different thread. `backfill: false` starts at "now" and follows
 * live; the client itself resumes from `lastSeq` on a reconnect, so a dropped
 * connection is gap-free and duplicate-free without any help from the callers.
 */
export interface EventHubStatus {
  connected: boolean;
  /** The last transport failure, cleared on a successful (re)connect. */
  error: string | null;
  lastSeq: number;
}

export interface EventHub {
  subscribe(listener: (item: StreamItem) => void): () => void;
  observeStatus(listener: () => void): () => void;
  status(): EventHubStatus;
  recent(): StreamItem[];
  close(): void;
}

const MAX_RECENT_EVENTS = 300;

function describe(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

export function createEventHub(client: EventsApi): EventHub {
  const listeners = new Set<(item: StreamItem) => void>();
  const statusListeners = new Set<() => void>();
  const recentItems: StreamItem[] = [];
  let current: EventHubStatus = { connected: false, error: null, lastSeq: 0 };

  const notifyStatus = (patch: Partial<EventHubStatus>): void => {
    current = { ...current, ...patch };
    for (const listener of statusListeners) listener();
  };

  const stream = client.events({
    backfill: false,
    onOpen: () => notifyStatus({ connected: true, error: null }),
    onError: (error) => notifyStatus({ connected: false, error: describe(error) }),
    onItem: (item) => {
      if (item.seq > current.lastSeq) current = { ...current, lastSeq: item.seq };
      recentItems.push(item);
      if (recentItems.length > MAX_RECENT_EVENTS) {
        recentItems.splice(0, recentItems.length - MAX_RECENT_EVENTS);
      }
      for (const listener of listeners) listener(item);
    },
  });

  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    observeStatus(listener) {
      statusListeners.add(listener);
      return () => statusListeners.delete(listener);
    },
    status: () => current,
    recent: () => [...recentItems],
    close() {
      stream.close();
      listeners.clear();
      statusListeners.clear();
      recentItems.length = 0;
    },
  };
}

/** Subscribe a component to the connection indicator. */
export function useEventStatus(hub: EventHub): EventHubStatus {
  return useSyncExternalStore(
    (onChange) => hub.observeStatus(onChange),
    () => hub.status(),
    () => hub.status(),
  );
}
