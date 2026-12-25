/**
 * Session filter / sort extensions (PRD §4.2). Each client runtime owns its
 * filter/sort points and a derived subscription for React consumers.
 */

import type { Session } from '../../contracts/api.ts';
import type { ExtensionPoint, ExtensionPointRegistry } from '../../shared/extension-registry.ts';
import { createObservableStore } from '../../shared/observable-store.ts';

export type SessionFilterExtension = (session: Session, context?: unknown) => boolean;
export type SessionSortExtension = (a: Session, b: Session, context?: unknown) => number;

export interface SessionFilterRegistration {
  readonly id: string;
  readonly pluginId: string;
  readonly filter: SessionFilterExtension;
}

export interface SessionSortRegistration {
  readonly id: string;
  readonly pluginId: string;
  readonly sort: SessionSortExtension;
}

export interface SessionExtensionRuntime {
  readonly filterPoint: ExtensionPoint<SessionFilterRegistration>;
  readonly sortPoint: ExtensionPoint<SessionSortRegistration>;
  subscribe(listener: () => void): () => void;
  getSnapshot(): number;
  registerFilter(registration: SessionFilterRegistration): () => void;
  registerSort(registration: SessionSortRegistration): () => void;
  filters(): readonly SessionFilterRegistration[];
  sorts(): readonly SessionSortRegistration[];
  applyFilters(sessions: readonly Session[], context?: unknown): Session[];
  applySorts(sessions: readonly Session[], context?: unknown): Session[];
  dispose(): void;
}

export function createSessionFilterExtensionPoint(
  registry: ExtensionPointRegistry,
): ExtensionPoint<SessionFilterRegistration> {
  return registry.create<SessionFilterRegistration>({
    id: 'session.filter',
    capability: ['ui:slots', 'ui:contribute'],
    dedupeById: true,
    sort: (a, b) => a.seq - b.seq,
  });
}

export function createSessionSortExtensionPoint(
  registry: ExtensionPointRegistry,
): ExtensionPoint<SessionSortRegistration> {
  return registry.create<SessionSortRegistration>({
    id: 'session.sort',
    capability: ['ui:slots', 'ui:contribute'],
    dedupeById: true,
    sort: (a, b) => a.seq - b.seq,
  });
}

export function createSessionExtensionRuntime(
  filterPoint: ExtensionPoint<SessionFilterRegistration>,
  sortPoint: ExtensionPoint<SessionSortRegistration>,
): SessionExtensionRuntime {
  const version = createObservableStore(0, { dedupe: true });
  let disposed = false;

  const emit = (): void => {
    if (disposed) return;
    version.update((current) => current + 1);
  };
  const unsubFilter = filterPoint.subscribe(emit);
  const unsubSort = sortPoint.subscribe(emit);

  const runtime: SessionExtensionRuntime = {
    filterPoint,
    sortPoint,
    subscribe(listener) {
      return version.subscribe(listener);
    },
    getSnapshot: () => version.getSnapshot(),
    registerFilter(registration) {
      return filterPoint.contribute({
        id: registration.id,
        pluginId: registration.pluginId,
        spec: registration,
      });
    },
    registerSort(registration) {
      return sortPoint.contribute({
        id: registration.id,
        pluginId: registration.pluginId,
        spec: registration,
      });
    },
    filters() {
      return filterPoint.resolved().map((entry) => entry.spec);
    },
    sorts() {
      return sortPoint.resolved().map((entry) => entry.spec);
    },
    applyFilters(sessions, context) {
      const list = [...sessions];
      const registered = runtime.filters();
      if (registered.length === 0) return list;
      return list.filter((session) => registered.every((entry) => entry.filter(session, context)));
    },
    applySorts(sessions, context) {
      const list = [...sessions];
      const registered = runtime.sorts();
      if (registered.length === 0) return list;
      return list.sort((a, b) => {
        for (const entry of registered) {
          const result = entry.sort(a, b, context);
          if (result !== 0) return result;
        }
        return 0;
      });
    },
    dispose() {
      unsubFilter();
      unsubSort();
      disposed = true;
      version.dispose();
    },
  };
  return runtime;
}
