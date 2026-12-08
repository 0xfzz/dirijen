/**
 * Thread event-folder registry (PRD §4.2).
 *
 * Plugins can fold custom SSE stream items (or core events) into their own
 * state by registering a reducer. The host calls every registered folder for
 * each incoming stream item; a folder returns its next state (or mutates and
 * returns void).
 */

import type { StreamItem } from '../../contracts/api.ts';
import { createExtensionPoint } from '../../shared/extension-registry.ts';

export type ThreadEventFolderReducer<TState = unknown> = (state: TState, item: StreamItem) => unknown;

export interface ThreadEventFolderRegistration<TState = unknown> {
  readonly id: string;
  readonly pluginId: string;
  readonly initial: TState;
  readonly reduce: ThreadEventFolderReducer<TState>;
}

export const threadEventFolderExtensionPoint = createExtensionPoint<ThreadEventFolderRegistration>({
  id: 'thread.eventFolder',
  capability: ['display:translate', 'ui:contribute'],
  dedupeById: true,
  sort: (a, b) => a.seq - b.seq,
});

export function subscribeThreadEventFolders(listener: () => void): () => void {
  return threadEventFolderExtensionPoint.subscribe(listener);
}

export function getThreadEventFoldersSnapshot(): number {
  return threadEventFolderExtensionPoint.getSnapshot();
}

export function registerThreadEventFolder<TState>(
  registration: ThreadEventFolderRegistration<TState>,
): () => void {
  return threadEventFolderExtensionPoint.contribute({
    id: registration.id,
    pluginId: registration.pluginId,
    spec: registration as ThreadEventFolderRegistration,
  });
}

export function getThreadEventFolders(): readonly ThreadEventFolderRegistration[] {
  return threadEventFolderExtensionPoint.resolved().map((entry) => entry.spec);
}
