/**
 * Instance-scoped pane mutation fan-out for the live `/api/events` stream.
 *
 * Panes are web-level state (not core sessions), so their changes cannot ride
 * the core event bus. They are published here and multiplexed onto the same SSE
 * response the client already holds open, exactly like plugin events: live-only,
 * no replay, no cursor. That keeps a `/pane/<id>` view identical in every tab
 * and device without polling.
 */

import type { Pane } from '@dirijen/web-sdk';

export type PaneStreamEvent =
  | { readonly type: 'pane.created'; readonly pane: Pane }
  | { readonly type: 'pane.updated'; readonly pane: Pane }
  | { readonly type: 'pane.deleted'; readonly paneId: string };

export interface DeliveredPaneEvent {
  readonly event: PaneStreamEvent;
  readonly paneId: string;
  readonly at: number;
}

export interface PaneEventBus {
  subscribe(listener: (event: DeliveredPaneEvent) => void): () => void;
  publish(event: PaneStreamEvent): void;
}

/** Create an isolated pane-event bus scoped to one server/client-state instance. */
export function createPaneEventBus(): PaneEventBus {
  const listeners = new Set<(event: DeliveredPaneEvent) => void>();

  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    publish(event) {
      if (listeners.size === 0) return;
      const delivered: DeliveredPaneEvent = {
        event,
        paneId: event.type === 'pane.deleted' ? event.paneId : event.pane.id,
        at: Date.now(),
      };
      for (const listener of listeners) {
        try {
          listener(delivered);
        } catch {
          // Isolate subscriber failures: the SSE route must stay healthy.
        }
      }
    },
  };
}
