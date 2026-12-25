import type { Message, Session } from '@dirijen/web-sdk';
import { createBrowserStorage, readJsonStorage, writeJsonStorage } from '@dirijen/web-sdk/client';
import { deriveTitleFromText } from '@dirijen/web-sdk/ui/format';
import { SESSION_TITLE_STORAGE_KEY } from '../lib/storage-keys.ts';

const TITLE_CACHE_KEY = SESSION_TITLE_STORAGE_KEY;
const memoryCache = new Map<string, string>();
let loadedFromStorage = false;

function ensureLoaded(): void {
  if (loadedFromStorage) return;
  loadedFromStorage = true;
  const parsed = readJsonStorage(createBrowserStorage(), TITLE_CACHE_KEY);
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return;
  for (const [id, title] of Object.entries(parsed as Record<string, unknown>)) {
    if (typeof title === 'string' && title.trim() !== '') memoryCache.set(id, title);
  }
}

/** Persisted *and* in-memory title caches keep only the most recent entries. */
const MAX_CACHED_TITLES = 200;

function trimTitleCache(): void {
  while (memoryCache.size > MAX_CACHED_TITLES) {
    const oldest = memoryCache.keys().next().value;
    if (oldest === undefined) break;
    memoryCache.delete(oldest);
  }
}

export function rememberSessionTitle(sessionId: string, title: string): void {
  ensureLoaded();
  const trimmed = title.trim();
  if (trimmed === '' || memoryCache.get(sessionId) === trimmed) return;
  memoryCache.delete(sessionId);
  memoryCache.set(sessionId, trimmed);
  trimTitleCache();
  const entries = [...memoryCache.entries()].slice(-MAX_CACHED_TITLES);
  writeJsonStorage(createBrowserStorage(), TITLE_CACHE_KEY, Object.fromEntries(entries));
}

export function cachedSessionTitle(sessionId: string): string | undefined {
  ensureLoaded();
  return memoryCache.get(sessionId);
}

export function forgetSessionTitle(sessionId: string): void {
  ensureLoaded();
  if (!memoryCache.delete(sessionId)) return;
  const entries = [...memoryCache.entries()].slice(-200);
  writeJsonStorage(createBrowserStorage(), TITLE_CACHE_KEY, Object.fromEntries(entries));
}

/**
 * A session's display name.
 *
 * Core fills `title` when the caller gave one (and never overwrites it). When it
 * did not, derive one from the first user prompt (and cache it locally so the
 * sidebar updates immediately too).
 */
/** Title known from the wire session or local cache, without the placeholder. */
export function sessionKnownTitle(session: Session): string | undefined {
  const title = session.title;
  if (title !== undefined && title.trim() !== '') return title.trim();
  const cached = cachedSessionTitle(session.id);
  return cached !== undefined && cached.trim() !== '' ? cached.trim() : undefined;
}

export function sessionTitle(session: Session, messages: readonly Message[]): string {
  const known = sessionKnownTitle(session);
  if (known !== undefined) return known;

  for (const message of messages) {
    if (message.sessionId !== session.id) continue;
    if (message.role !== 'user') continue;
    for (const block of message.blocks) {
      if (block.type !== 'text') continue;
      const derived = deriveTitleFromText(block.text, 72);
      if (derived !== null) {
        rememberSessionTitle(session.id, derived);
        return derived;
      }
    }
  }

  return 'Untitled conversation';
}

/** Display title for sidebar lists where only `Session` (plus local cache) is available. */
export function sessionListTitle(session: Session): string {
  return sessionKnownTitle(session) ?? 'Untitled conversation';
}

/** The one-word state a session shows, in the shell's vocabulary. */
export function sessionStateLabel(state: Session['state']): string {
  switch (state) {
    case 'starting':
      return 'starting';
    case 'idle':
      return 'idle';
    case 'working':
      return 'working';
    case 'blocked':
      return 'needs you';
    case 'done':
      return 'done';
    case 'cancelled':
      return 'cancelled';
    case 'exited':
      return 'exited';
    case 'errored':
      return 'error';
    case 'unknown':
      return 'unknown';
  }
}

/** A running turn: the composer offers Stop instead of Send. */
export function sessionIsBusy(state: Session['state']): boolean {
  return state === 'working' || state === 'starting';
}
