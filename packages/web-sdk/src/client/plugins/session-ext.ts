import type { Session } from '../../contracts/api.ts';
import { createLegacyExtensionPoint } from './legacy-point.ts';
import { getDefaultClientRuntime } from './legacy-runtime.ts';
import type { SessionFilterRegistration, SessionSortRegistration } from './session-ext-core.ts';

export * from './session-ext-core.ts';

export const sessionFilterExtensionPoint = createLegacyExtensionPoint(
  () => getDefaultClientRuntime().extensions.points.sessionFilter,
);

export const sessionSortExtensionPoint = createLegacyExtensionPoint(
  () => getDefaultClientRuntime().extensions.points.sessionSort,
);

export function subscribeSessionExtensions(listener: () => void): () => void {
  return getDefaultClientRuntime().sessionExtensions.subscribe(listener);
}

export function getSessionExtensionsSnapshot(): number {
  return getDefaultClientRuntime().sessionExtensions.getSnapshot();
}

export function registerSessionFilter(registration: SessionFilterRegistration): () => void {
  return getDefaultClientRuntime().sessionExtensions.registerFilter(registration);
}

export function registerSessionSort(registration: SessionSortRegistration): () => void {
  return getDefaultClientRuntime().sessionExtensions.registerSort(registration);
}

export function getSessionFilters(): readonly SessionFilterRegistration[] {
  return getDefaultClientRuntime().sessionExtensions.filters();
}

export function getSessionSorts(): readonly SessionSortRegistration[] {
  return getDefaultClientRuntime().sessionExtensions.sorts();
}

export function applySessionFilters(sessions: readonly Session[], context?: unknown): Session[] {
  return getDefaultClientRuntime().sessionExtensions.applyFilters(sessions, context);
}

export function applySessionSorts(sessions: readonly Session[], context?: unknown): Session[] {
  return getDefaultClientRuntime().sessionExtensions.applySorts(sessions, context);
}
