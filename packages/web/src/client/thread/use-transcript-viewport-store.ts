/**
 * React binding for the transcript viewport store: constructs one store per
 * mounted transcript, syncs message/session props silently during render, and
 * subscribes to rendered snapshot changes.
 */
import type { Message } from '@dirijen/web-sdk';
import { useState, useSyncExternalStore } from 'react';
import { TranscriptViewportStore } from './transcript-viewport-store.ts';

export function useTranscriptViewportStore({
  messages,
  sessionId,
  initialVisibleCount,
}: {
  readonly messages: readonly Message[];
  readonly sessionId: string | null;
  readonly initialVisibleCount: number;
}): TranscriptViewportStore {
  const [store] = useState(() => new TranscriptViewportStore({ initialVisibleCount }));
  store.syncInput({ messages, sessionId, initialVisibleCount });
  useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
  return store;
}
