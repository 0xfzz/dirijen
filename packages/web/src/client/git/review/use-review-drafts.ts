import { useCallback, useSyncExternalStore } from 'react';
import type { DraftReviewComment } from './anchor.ts';
import { type ReviewDraftStore, reviewDraftStore } from './draft-store.ts';

export function useReviewDrafts(
  sessionId: string,
  store: ReviewDraftStore = reviewDraftStore(),
): readonly DraftReviewComment[] {
  const read = useCallback(() => store.read(sessionId), [sessionId, store]);
  return useSyncExternalStore(store.subscribe, read, read);
}
