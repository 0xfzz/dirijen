/**
 * Shared read-only coordination lineage store for sidebar nesting and lightweight
 * badge counts: maps participant sessions to their virtual parent session and
 * compact row metadata off the shared coordination event bridge.
 */

import { useEffect, useSyncExternalStore } from 'react';
import { useOptionalApp } from '../hooks/app-context.tsx';
import { coordinationBridgeFor } from './event-bridge.ts';
import { CoordinationLineageStore } from './lineage-store.ts';
import {
  type CoordinationLineage,
  type CoordinationLineageMeta,
  EMPTY_COORDINATION_LINEAGE,
} from './selectors.ts';

export type { CoordinationLineage, CoordinationLineageMeta } from './selectors.ts';
/** @deprecated use CoordinationLineageMeta from selectors */
export type SessionCoordinationMeta = CoordinationLineageMeta;

type AppContextValue = NonNullable<ReturnType<typeof useOptionalApp>>;

const storesByClient = new WeakMap<object, CoordinationLineageStore>();

function storeFor(app: AppContextValue | null): CoordinationLineageStore | null {
  if (app === null) return null;
  let store = storesByClient.get(app.client);
  if (store === undefined) {
    store = new CoordinationLineageStore({
      client: app.client,
      bridge: coordinationBridgeFor(app.events),
    });
    storesByClient.set(app.client, store);
  }
  return store;
}

export function useCoordinationLineage(): CoordinationLineage {
  const app = useOptionalApp();
  const store = storeFor(app);

  useEffect(() => {
    if (store === null) return;
    return store.retain();
  }, [store]);

  return useSyncExternalStore(
    (listener) => (store !== null ? store.subscribe(listener) : () => {}),
    () => (store !== null ? store.getSnapshot() : EMPTY_COORDINATION_LINEAGE),
    () => EMPTY_COORDINATION_LINEAGE,
  );
}
