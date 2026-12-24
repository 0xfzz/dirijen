/**
 * Instant client cache + cross-component composer text injection for per-session
 * prompt drafts. Works alongside SQLite persistence (`/api/sessions/:id/draft`)
 * so switching sessions never loses unsent text or file references.
 */

import type { PromptReference } from '@dirijen/web-sdk';
import { createBrowserStorage, readJsonStorage, writeJsonStorage } from '@dirijen/web-sdk/client';
import {
  applyPromptDraftWrite,
  type CachedDraft,
  decodePromptDraftCache,
  encodePromptDraftCache,
  MAX_CACHED_DRAFTS,
  PROMPT_DRAFT_STORAGE_KEY,
} from './prompt-draft-cache.ts';

export type { CachedDraft } from './prompt-draft-cache.ts';

const STORAGE_KEY = PROMPT_DRAFT_STORAGE_KEY;

let memoryCache = new Map<string, CachedDraft>();
let storageHydrated = false;

function hydrateFromStorage(): void {
  if (storageHydrated) return;
  storageHydrated = true;
  const raw = readJsonStorage(createBrowserStorage(), STORAGE_KEY);
  memoryCache = decodePromptDraftCache(raw);
}

function flushToStorage(): void {
  writeJsonStorage(
    createBrowserStorage(),
    STORAGE_KEY,
    encodePromptDraftCache(memoryCache, MAX_CACHED_DRAFTS),
  );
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
  memoryCache = applyPromptDraftWrite(memoryCache, sessionId, text, references, updatedAt);
  flushToStorage();
}

export function clearCachedDraft(sessionId: string): void {
  hydrateFromStorage();
  if (memoryCache.has(sessionId)) {
    memoryCache = new Map(memoryCache);
    memoryCache.delete(sessionId);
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
