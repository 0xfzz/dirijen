/**
 * Thread event-folder registry (PRD §4.2).
 *
 * Plugins can fold custom SSE stream items (or core events) into their own
 * state by registering a reducer. The host calls every registered folder for
 * each incoming stream item; a folder returns its next state (or mutates and
 * returns void). Each client runtime owns its folder point.
 */

import type { StreamItem } from '../../contracts/api.ts';
import type { ExtensionPoint, ExtensionPointRegistry } from '../../shared/extension-registry.ts';

export type ThreadEventFolderReducer<TState = unknown> = (state: TState, item: StreamItem) => unknown;

export interface ThreadEventFolderRegistration<TState = unknown> {
  readonly id: string;
  readonly pluginId: string;
  readonly initial: TState;
  readonly reduce: ThreadEventFolderReducer<TState>;
}

export function createThreadEventFolderExtensionPoint(
  registry: ExtensionPointRegistry,
): ExtensionPoint<ThreadEventFolderRegistration> {
  return registry.create<ThreadEventFolderRegistration>({
    id: 'thread.eventFolder',
    capability: ['display:translate', 'ui:contribute'],
    dedupeById: true,
    sort: (a, b) => a.seq - b.seq,
  });
}

export function contributeThreadEventFolder<TState>(
  point: ExtensionPoint<ThreadEventFolderRegistration>,
  registration: ThreadEventFolderRegistration<TState>,
): () => void {
  return point.contribute({
    id: registration.id,
    pluginId: registration.pluginId,
    spec: registration as ThreadEventFolderRegistration,
  });
}
