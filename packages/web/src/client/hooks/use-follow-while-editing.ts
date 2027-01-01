/**
 * Editing text elsewhere is never a scroll. The composer can shrink and regrow
 * within one frame (replacing a selection, adding then removing a line); the
 * browser clamps the transcript's scroll position on the way, which would read
 * as the reader leaving the bottom.
 */
import { type RefObject, useEffect } from 'react';

export interface FollowState {
  getAutoFollow(): boolean;
  setAutoFollow(value: boolean): void;
  setPinned(value: boolean): void;
}

export function useFollowWhileEditing({
  scrollerRef,
  store,
  follow,
}: {
  readonly scrollerRef: RefObject<HTMLElement | null>;
  readonly store: FollowState;
  /** Scroll to the bottom. */
  readonly follow: () => void;
}): void {
  useEffect(() => {
    const scroller = scrollerRef.current;
    if (scroller === null || typeof requestAnimationFrame !== 'function') return;
    const page = scroller.ownerDocument;
    let frame: number | null = null;
    // Runs after the frame's scroll events, so it has the last word.
    const keepFollowing = (): void => {
      frame = null;
      store.setAutoFollow(true);
      store.setPinned(true);
      follow();
    };
    // A gesture on the transcript itself is the reader's, and wins.
    const release = (): void => {
      if (frame !== null) cancelAnimationFrame(frame);
      frame = null;
    };
    const onEdit = (event: Event): void => {
      if (frame !== null || !store.getAutoFollow()) return;
      if (scroller.contains(event.target as Node | null)) return;
      frame = requestAnimationFrame(keepFollowing);
    };
    const gestures = ['wheel', 'touchstart', 'pointerdown'] as const;
    page.addEventListener('beforeinput', onEdit, true);
    for (const gesture of gestures) scroller.addEventListener(gesture, release, { passive: true });
    return () => {
      release();
      page.removeEventListener('beforeinput', onEdit, true);
      for (const gesture of gestures) scroller.removeEventListener(gesture, release);
    };
  }, [follow, scrollerRef, store]);
}
