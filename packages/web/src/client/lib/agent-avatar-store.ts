import {
  createBrowserStorage,
  type KeyValueStorage,
  readJsonStorage,
  writeJsonStorage,
} from '@dirijen/web-sdk/client';
import type { AgentAvatarCustomization } from '@dirijen/web-sdk/ui';
import { useSyncExternalStore } from 'react';

const STORAGE_KEY = 'dirijen.agent-avatars.v1';

type AvatarCustomizationMap = Record<string, AgentAvatarCustomization>;

const listeners = new Set<() => void>();
let cachedRaw: AvatarCustomizationMap | null = null;

function readMap(storage?: KeyValueStorage): AvatarCustomizationMap {
  if (storage !== undefined) {
    const parsed = readJsonStorage<AvatarCustomizationMap>(storage, STORAGE_KEY);
    return parsed !== null && typeof parsed === 'object' ? parsed : {};
  }
  if (cachedRaw !== null) return cachedRaw;
  const parsed = readJsonStorage<AvatarCustomizationMap>(createBrowserStorage(), STORAGE_KEY);
  const resolved: AvatarCustomizationMap = parsed !== null && typeof parsed === 'object' ? parsed : {};
  cachedRaw = resolved;
  return resolved;
}

function writeMap(next: AvatarCustomizationMap, storage?: KeyValueStorage): void {
  if (storage !== undefined) {
    writeJsonStorage(storage, STORAGE_KEY, next);
    return;
  }
  cachedRaw = next;
  writeJsonStorage(createBrowserStorage(), STORAGE_KEY, next);
  for (const listener of listeners) {
    listener();
  }
}

export function getAgentAvatarCustomization(
  id: string,
  storage?: KeyValueStorage,
): AgentAvatarCustomization | undefined {
  const key = id.trim();
  if (key === '') return undefined;
  return readMap(storage)[key];
}

/** Resolve a customization from an ordered list of id keys (exact id, role fallback). */
export function resolveAgentAvatarCustomization(
  keys: readonly string[],
  storage?: KeyValueStorage,
): AgentAvatarCustomization | undefined {
  const map = readMap(storage);
  for (const key of keys) {
    const normalized = key.trim();
    if (normalized === '') continue;
    const found = map[normalized];
    if (found !== undefined) return found;
  }
  return undefined;
}

export function setAgentAvatarCustomization(
  id: string,
  customization: AgentAvatarCustomization,
  storage?: KeyValueStorage,
): void {
  const key = id.trim();
  if (key === '') return;
  const current = readMap(storage);
  writeMap(
    {
      ...current,
      [key]: customization,
    },
    storage,
  );
}

export function resetAgentAvatarCustomization(id: string, storage?: KeyValueStorage): void {
  const key = id.trim();
  if (key === '') return;
  const current = readMap(storage);
  if (!(key in current)) return;
  const next = { ...current };
  delete next[key];
  writeMap(next, storage);
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * Subscribe to persisted user customizations for a given agent `id`, with an
 * optional role fallback key (`role:<role>`) applied when no exact match exists.
 */
export function useAgentAvatarCustomization(id: string, role?: string): AgentAvatarCustomization | undefined {
  return useSyncExternalStore(
    subscribe,
    () =>
      getAgentAvatarCustomization(id) ??
      (role !== undefined && role.trim() !== ''
        ? getAgentAvatarCustomization(`role:${role.trim().toLowerCase()}`)
        : undefined),
    () => undefined,
  );
}
