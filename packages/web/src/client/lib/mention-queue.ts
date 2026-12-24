/**
 * Pure FIFO mention/request queue operations for `lib/composer-mention.ts`.
 *
 * The module holds the in-memory cache queues; these helpers keep identity and
 * ordering rules (FIFO append, drain-all, sequential request ids) testable.
 */
import { buildPromptReference, type PromptReference } from '@dirijen/web-sdk';

export const NOTE_KIND = 'selection';

/** Normalize a cross-panel mention input; empty names and null builds are rejected. */
export function normalizeMentionReference(reference: PromptReference | string): PromptReference | null {
  const value =
    typeof reference === 'string'
      ? buildPromptReference({ kind: NOTE_KIND, name: 'Mention', label: reference })
      : reference;
  if (value === null || value.name.trim() === '') return null;
  return value;
}

export interface MentionQueue<T> {
  readonly items: readonly T[];
}

export function emptyMentionQueue<T>(): MentionQueue<T> {
  return { items: [] };
}

export function appendMentionItem<T>(queue: MentionQueue<T>, item: T): MentionQueue<T> {
  return { items: [...queue.items, item] };
}

export function drainMentionQueue<T>(queue: MentionQueue<T>): {
  readonly items: T[];
  readonly queue: MentionQueue<T>;
} {
  return { items: [...queue.items], queue: emptyMentionQueue<T>() };
}

/** Allocate the next request id and advance the counter. */
export function allocateMentionRequestId(nextId: number): { readonly id: number; readonly nextId: number } {
  return { id: nextId, nextId: nextId + 1 };
}
