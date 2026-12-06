/**
 * Session filter / sort extensions (PRD §4.2).
 */

import type { Session } from '../../contracts/api.ts';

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

const filters = new Map<string, SessionFilterRegistration>();
const sorts = new Map<string, SessionSortRegistration>();
const sessionExtListeners = new Set<() => void>();
let sessionExtVersion = 0;

function emitSessionExtChange(): void {
  sessionExtVersion += 1;
  for (const listener of sessionExtListeners) {
    listener();
  }
}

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
  filters.set(registration.id, registration);
  emitSessionExtChange();
  return () => {
    if (filters.delete(registration.id)) emitSessionExtChange();
  };
}

export function registerSessionSort(registration: SessionSortRegistration): () => void {
  sorts.set(registration.id, registration);
  emitSessionExtChange();
  return () => {
    if (sorts.delete(registration.id)) emitSessionExtChange();
  };
}

export function getSessionFilters(): readonly SessionFilterRegistration[] {
  return [...filters.values()];
}

export function getSessionSorts(): readonly SessionSortRegistration[] {
  return [...sorts.values()];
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
