/**
 * One-way hand-off from the Files or Git Changes panel (or text selection action)
 * to the active session's Composer. Queues a FIFO list of `PromptReference` items
 * so rapid multi-clicks never drop a mention.
 */

import { buildPromptReference, type PromptReference } from '@dirijen/web-sdk';
import {
  buildSessionPromptReferenceFromSession,
  type SessionMentionSource,
} from '../composer/completion-logic.ts';

type Listener = () => void;

const listeners = new Set<Listener>();
const queue: PromptReference[] = [];

export function mentionInComposer(reference: PromptReference | string): void {
  const value =
    typeof reference === 'string'
      ? buildPromptReference({ kind: 'selection', name: 'Mention', label: reference })
      : reference;
  if (value === null || value.name.trim() === '') return;
  queue.push(value);
  for (const listener of listeners) listener();
}

/**
 * Insert a session reference into the currently focused session's composer.
 * Used by every session action menu so any session can be mentioned without
 * first switching to it.
 */
export function mentionSessionInActiveComposer(
  session: SessionMentionSource,
  titleOverride?: string | undefined,
): PromptReference | null {
  const reference = buildSessionPromptReferenceFromSession(session, titleOverride);
  if (reference === null) return null;
  mentionInComposer(reference);
  return reference;
}

export function subscribeMentions(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function takePendingMentions(): PromptReference[] {
  if (queue.length === 0) return [];
  return queue.splice(0, queue.length);
}
