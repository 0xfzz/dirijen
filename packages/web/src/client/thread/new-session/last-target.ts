import { createBrowserStorage, readJsonStorage, writeJsonStorage } from '@dirijen/web-sdk/client';

const LAST_TARGET_KEY = 'dirijen:last-target';

export interface SavedTarget {
  workspaceId?: string;
  cwd?: string;
}

/** Read the most recently selected workspace & working folder from browser storage. */
export function readLastTarget(): SavedTarget {
  const parsed = readJsonStorage<{ workspaceId?: unknown; cwd?: unknown }>(
    createBrowserStorage(),
    LAST_TARGET_KEY,
  );
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
  return {
    ...(typeof parsed.workspaceId === 'string' ? { workspaceId: parsed.workspaceId } : {}),
    ...(typeof parsed.cwd === 'string' ? { cwd: parsed.cwd } : {}),
  };
}

/** Persist the workspace & working folder used to start or resume a conversation. */
export function saveLastTarget(workspaceId: string, cwd: string): void {
  writeJsonStorage(createBrowserStorage(), LAST_TARGET_KEY, { workspaceId, cwd });
}
