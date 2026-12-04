/**
 * Instant client cache + cross-component composer text injection for per-session
 * prompt drafts. Works alongside SQLite persistence (`/api/sessions/:id/draft`)
 * so switching sessions never loses unsent text or file references.
 */

import type { PromptReference } from '../../shared/prompt-reference.ts';
import { createBrowserStorage, readJsonStorage, writeJsonStorage } from './storage.ts';

export interface CachedDraft {
  readonly text: string;
  readonly references: readonly PromptReference[];
  readonly updatedAt: number;
}

const STORAGE_KEY = 'dirijen:session-drafts';
const MAX_CACHED_DRAFTS = 100;

const memoryCache = new Map<string, CachedDraft>();
let storageHydrated = false;

function hydrateFromStorage(): void {
  if (storageHydrated) return;
  storageHydrated = true;
  const raw = readJsonStorage<Record<string, unknown>>(createBrowserStorage(), STORAGE_KEY);
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return;
  for (const [sessionId, entry] of Object.entries(raw)) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const obj = entry as { text?: unknown; references?: unknown; updatedAt?: unknown };
    if (typeof obj.text !== 'string') continue;
    const references = Array.isArray(obj.references) ? (obj.references as PromptReference[]) : [];
    const updatedAt = typeof obj.updatedAt === 'number' ? obj.updatedAt : 0;
    if (obj.text === '' && references.length === 0) continue;
    memoryCache.set(sessionId, { text: obj.text, references, updatedAt });
  }
}

function flushToStorage(): void {
  const entries = [...memoryCache.entries()]
    .sort((a, b) => b[1].updatedAt - a[1].updatedAt)
    .slice(0, MAX_CACHED_DRAFTS);
  const record: Record<string, CachedDraft> = {};
  for (const [id, value] of entries) {
    record[id] = value;
  }
  writeJsonStorage(createBrowserStorage(), STORAGE_KEY, record);
}

export function readCachedDraft(sessionId: string): CachedDraft {
  hydrateFromStorage();
  return memoryCache.get(sessionId) ?? { text: '', references: [], updatedAt: 0 };
}

export function writeCachedDraft(
  sessionId: string,
  text: string,
  references: readonly PromptReference[],
  updatedAt = Date.now(),
): void {
  hydrateFromStorage();
  if (text === '' && references.length === 0) {
    memoryCache.delete(sessionId);
  } else {
    memoryCache.set(sessionId, {
      text,
      references: [...references],
      updatedAt,
    });
  }
  flushToStorage();
}

export function clearCachedDraft(sessionId: string): void {
  hydrateFromStorage();
  if (memoryCache.delete(sessionId)) {
    flushToStorage();
  }
}

type PromptLoadListener = (text: string) => void;
const promptListeners = new Set<PromptLoadListener>();

export function loadPromptInComposer(text: string): void {
  if (text.trim() === '') return;
  for (const listener of promptListeners) {
    listener(text);
  }
}

export function subscribeComposerPromptLoad(listener: PromptLoadListener): () => void {
  promptListeners.add(listener);
  return () => {
    promptListeners.delete(listener);
  };
}
