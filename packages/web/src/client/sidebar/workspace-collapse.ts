import { createBrowserStorage, readJsonStorage, writeJsonStorage } from '@dirijen/web-sdk/client';
import { useCallback, useSyncExternalStore } from 'react';

const COLLAPSED_WORKSPACES_KEY = 'dirijen:collapsed-workspaces:v1';

let loaded = false;
let collapsedIds = new Set<string>();
const listeners = new Set<() => void>();

function ensureLoaded(): void {
  if (loaded) return;
  loaded = true;
  const parsed = readJsonStorage<unknown>(createBrowserStorage(), COLLAPSED_WORKSPACES_KEY);
  if (!Array.isArray(parsed)) return;
  collapsedIds = new Set(parsed.filter((item): item is string => typeof item === 'string' && item !== ''));
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getSnapshot(): Set<string> {
  ensureLoaded();
  return collapsedIds;
}

function setWorkspaceCollapsed(workspaceId: string, collapsed: boolean): void {
  ensureLoaded();
  const has = collapsedIds.has(workspaceId);
  if (has === collapsed) return;
  const next = new Set(collapsedIds);
  if (collapsed) next.add(workspaceId);
  else next.delete(workspaceId);
  collapsedIds = next;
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
