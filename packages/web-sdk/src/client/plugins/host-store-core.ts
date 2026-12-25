/**
 * Observable read-only client `HostStore` exposed as `sdk.store` and
 * `useHostStore(selector)`. Gives plugins uniform reactive access to sessions,
 * workspaces, panes, attention requests, route, focus, and connection state
 * without duplicating HTTP fetches or SSE reducers.
 *
 * Each `createHostStore()` instance owns its snapshot and listener set; the
 * exported `hostStore`/`getHostStore()`/`updateHostStoreState()` names are
 * temporary wrappers over the installed default runtime.
 */

import type { AdapterSummary, AttentionRequest, Pane, Session, Workspace } from '../../contracts/api.ts';
import { createObservableStore } from '../../shared/observable-store.ts';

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

export interface HostStoreController extends HostStore {
  update(patch: Partial<HostStoreSnapshot> | ((prev: HostStoreSnapshot) => HostStoreSnapshot)): void;
  reset(initialState?: Partial<HostStoreSnapshot>): void;
  dispose(): void;
}

export function createInitialHostState(initial: Partial<HostStoreSnapshot> = {}): HostStoreSnapshot {
  return {
    sessions: initial.sessions ?? [],
    archivedSessions: initial.archivedSessions ?? [],
    workspaces: initial.workspaces ?? [],
    panes: initial.panes ?? [],
    adapters: initial.adapters ?? [],
    attention: initial.attention ?? [],
    route: initial.route ?? { kind: 'home' },
    focus: initial.focus ?? {},
    connectionStatus: initial.connectionStatus ?? { connected: false, error: null },
    loading: initial.loading ?? false,
    serverCwd: initial.serverCwd ?? '',
  };
}

export function createHostStore(initialState?: Partial<HostStoreSnapshot>): HostStoreController {
  let store = createObservableStore(createInitialHostState(initialState), { dedupe: true });

  return {
    getState: () => store.getSnapshot(),
    subscribe(listener) {
      return store.subscribe(listener);
    },
    update(patch) {
      const current = store.getSnapshot();
      const next = typeof patch === 'function' ? patch(current) : { ...current, ...patch };
      store.set(next);
    },
    reset(nextInitial?: Partial<HostStoreSnapshot>) {
      store.set(createInitialHostState(nextInitial));
    },
    dispose() {
      store.dispose();
      // Host-store disposal resets the snapshot without freezing the controller.
      store = createObservableStore(createInitialHostState(), { dedupe: true });
    },
  };
}
