/**
 * Thread event-folder registry (PRD §4.2).
 *
 * Plugins can fold custom SSE stream items (or core events) into their own
 * state by registering a reducer. The host calls every registered folder for
 * each incoming stream item; a folder returns its next state (or mutates and
 * returns void).
 */

import type { StreamItem } from '../../contracts/api.ts';

export type ThreadEventFolderReducer<TState = unknown> = (state: TState, item: StreamItem) => unknown;

export interface ThreadEventFolderRegistration<TState = unknown> {
  readonly id: string;
  readonly pluginId: string;
  readonly initial: TState;
  readonly reduce: ThreadEventFolderReducer<TState>;
}

const folders = new Map<string, ThreadEventFolderRegistration>();

export function registerThreadEventFolder<TState>(
  registration: ThreadEventFolderRegistration<TState>,
): () => void {
  folders.set(registration.id, registration as ThreadEventFolderRegistration);
  return () => {
    folders.delete(registration.id);
  };
}

export function getThreadEventFolders(): readonly ThreadEventFolderRegistration[] {
  return [...folders.values()];
}
