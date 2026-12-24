/**
 * Pure per-session prompt draft cache helpers.
 *
 * Extracted from `lib/prompt-drafts.ts`: storage decode rules, newest-first
 * trimming to the cache cap, and write/delete application.
 */
import type { PromptReference } from '@dirijen/web-sdk';

export interface CachedDraft {
  readonly text: string;
  readonly references: readonly PromptReference[];
  readonly updatedAt: number;
}

export const PROMPT_DRAFT_STORAGE_KEY = 'dirijen:session-drafts';
export const MAX_CACHED_DRAFTS = 100;

/** Decode persisted drafts, dropping malformed entries and empty drafts. */
export function decodePromptDraftCache(raw: unknown): Map<string, CachedDraft> {
  const cache = new Map<string, CachedDraft>();
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return cache;
  for (const [sessionId, entry] of Object.entries(raw)) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const obj = entry as { text?: unknown; references?: unknown; updatedAt?: unknown };
    if (typeof obj.text !== 'string') continue;
    const references = Array.isArray(obj.references) ? (obj.references as PromptReference[]) : [];
    const updatedAt = typeof obj.updatedAt === 'number' ? obj.updatedAt : 0;
    if (obj.text === '' && references.length === 0) continue;
    cache.set(sessionId, { text: obj.text, references, updatedAt });
  }
  return cache;
}

/** Serialize the newest `max` drafts (highest updatedAt first) into a storage record. */
export function encodePromptDraftCache(
  cache: ReadonlyMap<string, CachedDraft>,
  max = MAX_CACHED_DRAFTS,
): Record<string, CachedDraft> {
  const entries = [...cache.entries()].sort((a, b) => b[1].updatedAt - a[1].updatedAt).slice(0, max);
  const record: Record<string, CachedDraft> = {};
  for (const [id, value] of entries) {
    record[id] = value;
  }
  return record;
}

/** Apply one draft write; empty text with no references deletes the entry. */
export function applyPromptDraftWrite(
  cache: ReadonlyMap<string, CachedDraft>,
  sessionId: string,
  text: string,
  references: readonly PromptReference[],
  updatedAt: number,
): Map<string, CachedDraft> {
  const next = new Map(cache);
  if (text === '' && references.length === 0) {
    next.delete(sessionId);
  } else {
    next.set(sessionId, { text, references: [...references], updatedAt });
  }
  return next;
}
