/**
 * Session filter / sort extensions (PRD §4.2).
 */

import type { Session } from '../../contracts/api.ts';
import { createExtensionPoint } from '../../shared/extension-registry.ts';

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

export const sessionFilterExtensionPoint = createExtensionPoint<SessionFilterRegistration>({
  id: 'session.filter',
  capability: ['ui:slots', 'ui:contribute'],
  dedupeById: true,
  sort: (a, b) => a.seq - b.seq,
});

export const sessionSortExtensionPoint = createExtensionPoint<SessionSortRegistration>({
  id: 'session.sort',
  capability: ['ui:slots', 'ui:contribute'],
  dedupeById: true,
  sort: (a, b) => a.seq - b.seq,
});

const sessionExtListeners = new Set<() => void>();
let sessionExtVersion = 0;

function emitSessionExtChange(): void {
  sessionExtVersion += 1;
  for (const listener of sessionExtListeners) {
    listener();
  }
}

sessionFilterExtensionPoint.subscribe(emitSessionExtChange);
sessionSortExtensionPoint.subscribe(emitSessionExtChange);

export function subscribeSessionExtensions(listener: () => void): () => void {
  sessionExtListeners.add(listener);
  return () => {
    sessionExtListeners.delete(listener);
  };
}

export function getSessionExtensionsSnapshot(): number {
  return sessionExtVersion;
}

export function registerSessionFilter(registration: SessionFilterRegistration): () => void {
  return sessionFilterExtensionPoint.contribute({
    id: registration.id,
    pluginId: registration.pluginId,
    spec: registration,
  });
}

export function registerSessionSort(registration: SessionSortRegistration): () => void {
  return sessionSortExtensionPoint.contribute({
    id: registration.id,
    pluginId: registration.pluginId,
    spec: registration,
  });
}

export function getSessionFilters(): readonly SessionFilterRegistration[] {
  return sessionFilterExtensionPoint.resolved().map((entry) => entry.spec);
}

export function getSessionSorts(): readonly SessionSortRegistration[] {
  return sessionSortExtensionPoint.resolved().map((entry) => entry.spec);
}

export function applySessionFilters(sessions: readonly Session[], context?: unknown): Session[] {
  const list = [...sessions];
  const registered = getSessionFilters();
  if (registered.length === 0) return list;
  return list.filter((session) => registered.every((entry) => entry.filter(session, context)));
}

export function applySessionSorts(sessions: readonly Session[], context?: unknown): Session[] {
  const list = [...sessions];
  const registered = getSessionSorts();
  if (registered.length === 0) return list;
  return list.sort((a, b) => {
    for (const entry of registered) {
      const result = entry.sort(a, b, context);
      if (result !== 0) return result;
    }
    return 0;
  });
}
