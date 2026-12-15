import type { Message } from '@dirijen/web-sdk';
import { useSyncExternalStore } from 'react';

const EMPTY_MESSAGES: readonly Message[] = [];

const messagesBySession = new Map<string, readonly Message[]>();
const listenersBySession = new Map<string, Set<() => void>>();

function emit(sessionId: string): void {
  const listeners = listenersBySession.get(sessionId);
  if (listeners === undefined) return;
  for (const listener of listeners) {
    listener();
  }
}

export function publishThreadMessages(sessionId: string, messages: readonly Message[]): void {
  if (messagesBySession.get(sessionId) === messages) return;
  messagesBySession.set(sessionId, messages);
  emit(sessionId);
}

export function getThreadMessages(sessionId: string | undefined): readonly Message[] {
  if (sessionId === undefined) return EMPTY_MESSAGES;
  return messagesBySession.get(sessionId) ?? EMPTY_MESSAGES;
}

function subscribeSession(sessionId: string | undefined, listener: () => void): () => void {
  if (sessionId === undefined) return () => {};
  let set = listenersBySession.get(sessionId);
  if (set === undefined) {
    set = new Set();
    listenersBySession.set(sessionId, set);
  }
  set.add(listener);
  return () => {
    set?.delete(listener);
    if (set?.size === 0) {
      listenersBySession.delete(sessionId);
    }
  };
}

/**
 * Subscribe to a session's latest folded messages without storing them in parent
 * shell state (avoiding 60fps root re-renders during streaming).
 */
export function useThreadMessages(sessionId: string | undefined, enabled = true): readonly Message[] {
  const activeId = enabled ? sessionId : undefined;
  return useSyncExternalStore(
    (listener) => subscribeSession(activeId, listener),
    () => getThreadMessages(activeId),
    () => EMPTY_MESSAGES,
  );
}
