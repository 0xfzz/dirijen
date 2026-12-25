import { createBrowserStorage, readJsonStorage, writeJsonStorage } from '@dirijen/web-sdk/client';
import { useCallback, useSyncExternalStore } from 'react';
import { COLLAPSED_WORKSPACES_STORAGE_KEY } from '../lib/storage-keys.ts';

const COLLAPSED_WORKSPACES_KEY = COLLAPSED_WORKSPACES_STORAGE_KEY;

let collapsedIds = new Set<string>();
let collapsedSnapshotJson = '[]';
const listeners = new Set<() => void>();

function parseCollapsedIds(parsed: unknown): Set<string> {
  if (!Array.isArray(parsed)) return new Set<string>();
  return new Set(parsed.filter((item): item is string => typeof item === 'string' && item !== ''));
}

function refreshFromStorage(): void {
  const next = parseCollapsedIds(readJsonStorage(createBrowserStorage(), COLLAPSED_WORKSPACES_KEY));
  const nextJson = JSON.stringify([...next].sort());
  if (nextJson === collapsedSnapshotJson) return;
  collapsedIds = next;
  collapsedSnapshotJson = nextJson;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getSnapshot(): Set<string> {
  // Re-read persisted state so external localStorage changes (another tab or a
  // different host/test instance) are reflected without restarting the module.
  refreshFromStorage();
  return collapsedIds;
}

function setWorkspaceCollapsed(workspaceId: string, collapsed: boolean): void {
  refreshFromStorage();
  const has = collapsedIds.has(workspaceId);
  if (has === collapsed) return;
  const next = new Set(collapsedIds);
  if (collapsed) next.add(workspaceId);
  else next.delete(workspaceId);
  collapsedIds = next;
  collapsedSnapshotJson = JSON.stringify([...next].sort());
  writeJsonStorage(createBrowserStorage(), COLLAPSED_WORKSPACES_KEY, [...next]);
  for (const listener of listeners) listener();
}

/** Persist expand/collapse state for sidebar workspace groups across reloads. */
export function useWorkspaceCollapsed(workspaceId: string): readonly [boolean, (collapsed: boolean) => void] {
  const snapshot = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  const collapsed = snapshot.has(workspaceId);
  const setCollapsed = useCallback(
    (next: boolean) => {
      setWorkspaceCollapsed(workspaceId, next);
    },
    [workspaceId],
  );
  return [collapsed, setCollapsed] as const;
}
