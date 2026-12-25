/**
 * Wire error and multiplexed stream contracts for interface C.
 *
 * Types only. Re-exported from `../api.ts` so the public contract surface is
 * unchanged.
 */
import type { StreamItem as CoreStreamItem } from '@dirijen/protocol';

import type { Pane } from './pane-workspace.ts';

/**
 * The one error shape on the wire. Core errors keep their `code`; the status was
 * chosen by `src/server/http.ts` from that code (never from the message).
 *
 * The UI renders `message` and `hint` as text (FR-7): `hint` is core's own
 * remediation advice, which is why `web` never invents one.
 */
export interface WireErrorBody {
  error: {
    code: string;
    message: string;
    hint?: string;
  };
}

/** A plugin-multiplexed event delivered over the existing `/api/events` SSE stream. */
export interface PluginStreamItem {
  readonly stream: 'plugin';
  readonly seq: number;
  readonly at: number;
  readonly sessionId: string | null;
  readonly pluginId: string;
  readonly event: {
    readonly type: string;
    readonly data?: unknown;
  };
}

/** Live pane state, multiplexed onto `/api/events` next to agent/runtime events. */
export interface PaneStreamItem {
  readonly stream: 'pane';
  readonly seq: number;
  readonly at: number;
  /** Panes are global; kept for a uniform field set with the other streams. */
  readonly sessionId: null;
  readonly paneId: string;
  readonly event:
    | { readonly type: 'pane.created' | 'pane.updated'; readonly pane: Pane }
    | { readonly type: 'pane.deleted' };
}

/** Web-level stream item: core agent/runtime events plus plugin and pane events. */
export type StreamItem = CoreStreamItem | PluginStreamItem | PaneStreamItem;
