/**
 * One-way hand-off from the Files or Git Changes panel (or text selection action)
 * to the active session's Composer. Queues a FIFO list of `PromptReference` items
 * so rapid multi-clicks never drop a mention.
 */

import type { PromptReference } from '@dirijen/web-sdk';
import {
  buildSessionPromptReferenceFromSession,
  type SessionMentionSource,
} from '../composer/completion-logic.ts';
import {
  allocateMentionRequestId,
  appendMentionItem,
  drainMentionQueue,
  emptyMentionQueue,
  type MentionQueue,
  normalizeMentionReference,
} from './mention-queue.ts';

type Listener = () => void;

const listeners = new Set<Listener>();
let queue: MentionQueue<PromptReference> = emptyMentionQueue();

export function mentionInComposer(reference: PromptReference | string): void {
  const value = normalizeMentionReference(reference);
  if (value === null) return;
  queue = appendMentionItem(queue, value);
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
  const drained = drainMentionQueue(queue);
  queue = drained.queue;
  return drained.items;
}

export interface PendingMentionRequest {
  readonly id: number;
  readonly kind: 'trigger' | 'insert';
  readonly trigger?: '@' | undefined;
  readonly mentionKind?: 'agent-profile' | 'agent-session' | undefined;
  readonly profileId?: string | undefined;
  readonly sessionId?: string | undefined;
  readonly label?: string | undefined;
}

const requestListeners = new Set<Listener>();
let requestQueue: MentionQueue<PendingMentionRequest> = emptyMentionQueue();
let nextRequestId = 1;

/** Ask the mounted composer to open the files/folders `@` palette. */
export function requestComposerMentionTrigger(trigger: '@'): void {
  const allocated = allocateMentionRequestId(nextRequestId);
  nextRequestId = allocated.nextId;
  requestQueue = appendMentionItem(requestQueue, { id: allocated.id, kind: 'trigger', trigger });
  for (const listener of requestListeners) listener();
}

/** Ask the mounted composer to insert a specific delegation mention or open its picker. */
export function requestComposerMention(
  kind: 'agent-profile' | 'agent-session',
  payload: { readonly profileId?: string; readonly sessionId?: string; readonly label?: string } = {},
): void {
  const allocated = allocateMentionRequestId(nextRequestId);
  nextRequestId = allocated.nextId;
  requestQueue = appendMentionItem(requestQueue, {
    id: allocated.id,
    kind: 'insert',
    mentionKind: kind,
    ...payload,
  });
  for (const listener of requestListeners) listener();
}

export function subscribeMentionRequests(listener: Listener): () => void {
  requestListeners.add(listener);
  return () => {
    requestListeners.delete(listener);
  };
}

export function takePendingMentionRequests(): PendingMentionRequest[] {
  const drained = drainMentionQueue(requestQueue);
  requestQueue = drained.queue;
  return drained.items;
}
