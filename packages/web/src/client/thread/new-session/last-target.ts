import {
  createBrowserStorage,
  type KeyValueStorage,
  readJsonStorage,
  writeJsonStorage,
} from '@dirijen/web-sdk/client';

import { LAST_TARGET_STORAGE_KEY } from '../../lib/storage-keys.ts';

const LAST_TARGET_KEY = LAST_TARGET_STORAGE_KEY;

export interface SavedTarget {
  workspaceId?: string;
  cwd?: string;
}

/** Read the most recently selected workspace & working folder from browser storage. */
export function readLastTarget(storage: KeyValueStorage = createBrowserStorage()): SavedTarget {
  const parsed = readJsonStorage(storage, LAST_TARGET_KEY);
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
  const workspaceId = Reflect.get(parsed, 'workspaceId');
  const cwd = Reflect.get(parsed, 'cwd');
  return {
    ...(typeof workspaceId === 'string' ? { workspaceId } : {}),
    ...(typeof cwd === 'string' ? { cwd } : {}),
  };
}

/** Persist the workspace & working folder used to start or resume a conversation. */
export function saveLastTarget(
  workspaceId: string,
  cwd: string,
  storage: KeyValueStorage = createBrowserStorage(),
): void {
  writeJsonStorage(storage, LAST_TARGET_KEY, { workspaceId, cwd });
}
