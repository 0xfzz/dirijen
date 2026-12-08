/**
 * Observable read-only client `HostStore` exposed as `sdk.store` and
 * `useHostStore(selector)`. Gives plugins uniform reactive access to sessions,
 * workspaces, panes, attention requests, route, focus, and connection state
 * without duplicating HTTP fetches or SSE reducers.
 */

import type { AdapterSummary, AttentionRequest, Pane, Session, Workspace } from '../../contracts/api.ts';

export interface HostRouteSnapshot {
  readonly kind: string;
  readonly sessionId?: string | undefined;
  readonly paneId?: string | undefined;
  readonly pageId?: string | undefined;
}

export interface HostFocusSnapshot {
  readonly workspaceId?: string | undefined;
  readonly paneId?: string | undefined;
  readonly paneSlotIndex?: number | undefined;
  readonly sessionId?: string | undefined;
  readonly surface?: string | undefined;
}

export interface HostStoreSnapshot {
  readonly sessions: readonly Session[];
  readonly archivedSessions: readonly Session[];
  readonly workspaces: readonly Workspace[];
  readonly panes: readonly Pane[];
  readonly adapters: readonly AdapterSummary[];
  readonly attention: readonly AttentionRequest[];
  readonly route: HostRouteSnapshot;
  readonly focus: HostFocusSnapshot;
  readonly connectionStatus: { readonly connected: boolean; readonly error: string | null };
  readonly loading: boolean;
  readonly serverCwd: string;
}

export interface HostStore {
  getState(): HostStoreSnapshot;
  subscribe(listener: () => void): () => void;
}

const INITIAL_HOST_STATE: HostStoreSnapshot = {
  sessions: [],
  archivedSessions: [],
  workspaces: [],
  panes: [],
  adapters: [],
  attention: [],
  route: { kind: 'home' },
  focus: {},
  connectionStatus: { connected: false, error: null },
  loading: false,
  serverCwd: '',
};

let currentState: HostStoreSnapshot = INITIAL_HOST_STATE;
const listeners = new Set<() => void>();

function notify(): void {
  for (const listener of listeners) {
    listener();
  }
}

export const hostStore: HostStore = {
  getState: () => currentState,
  subscribe(listener) {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
};

export function getHostStore(): HostStore {
  return hostStore;
}

/** Internal host updater invoked by `@dirijen/web` as state projections change. */
export function updateHostStoreState(
  patch: Partial<HostStoreSnapshot> | ((prev: HostStoreSnapshot) => HostStoreSnapshot),
): void {
  const next = typeof patch === 'function' ? patch(currentState) : { ...currentState, ...patch };
  if (Object.is(next, currentState)) return;
  currentState = next;
  notify();
}

export function resetHostStoreForTest(): void {
  currentState = INITIAL_HOST_STATE;
  notify();
}
