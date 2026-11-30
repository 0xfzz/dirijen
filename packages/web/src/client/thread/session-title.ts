import type { Message, Session } from '../../shared/api.ts';
import { deriveTitleFromText } from '../lib/format.ts';

const TITLE_CACHE_KEY = 'dirijen:session-titles:v1';
const memoryCache = new Map<string, string>();
let loadedFromStorage = false;

function ensureLoaded(): void {
  if (loadedFromStorage) return;
  loadedFromStorage = true;
  if (typeof window === 'undefined') return;
  try {
    const raw = window.localStorage.getItem(TITLE_CACHE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    for (const [id, title] of Object.entries(parsed)) {
      if (typeof title === 'string' && title.trim() !== '') memoryCache.set(id, title);
    }
  } catch {
    // Storage may be unavailable or malformed; ignore.
  }
}

export function rememberSessionTitle(sessionId: string, title: string): void {
  ensureLoaded();
  const trimmed = title.trim();
  if (trimmed === '' || memoryCache.get(sessionId) === trimmed) return;
  memoryCache.set(sessionId, trimmed);
  if (typeof window === 'undefined') return;
  try {
    const entries = [...memoryCache.entries()].slice(-200);
    window.localStorage.setItem(TITLE_CACHE_KEY, JSON.stringify(Object.fromEntries(entries)));
  } catch {
    // Ignore quota/storage failures.
  }
}

export function cachedSessionTitle(sessionId: string): string | undefined {
  ensureLoaded();
  return memoryCache.get(sessionId);
}

/**
 * A session's display name.
 *
 * Core fills `title` when the caller gave one (and never overwrites it). When it
 * did not, derive one from the first user prompt (and cache it locally so the
 * sidebar updates immediately too).
 */
export function sessionTitle(session: Session, messages: readonly Message[]): string {
  const title = session.title;
  if (title !== undefined && title.trim() !== '') return title.trim();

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

  return cachedSessionTitle(session.id) ?? 'Untitled conversation';
}

/** Display title for sidebar lists where only `Session` (plus local cache) is available. */
export function sessionListTitle(session: Session): string {
  const title = session.title;
  if (title !== undefined && title.trim() !== '') return title.trim();
  return cachedSessionTitle(session.id) ?? 'Untitled conversation';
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
