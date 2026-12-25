import type { HostStore, HostStoreSnapshot } from './host-store-core.ts';
import { getDefaultClientRuntime } from './legacy-runtime.ts';

export * from './host-store-core.ts';

export const hostStore: HostStore = {
  getState: () => getDefaultClientRuntime().hostStore.getState(),
  subscribe: (listener) => getDefaultClientRuntime().hostStore.subscribe(listener),
};

export function getHostStore(): HostStore {
  return getDefaultClientRuntime().hostStore;
}

/** Internal host updater invoked by `@dirijen/web` as state projections change. */
export function updateHostStoreState(
  patch: Partial<HostStoreSnapshot> | ((prev: HostStoreSnapshot) => HostStoreSnapshot),
): void {
  getDefaultClientRuntime().hostStore.update(patch);
}
