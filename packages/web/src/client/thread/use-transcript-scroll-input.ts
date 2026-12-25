/**
 * Transcript scroll gesture listeners: wheel/touch unpin and page older history
 * when the reader keeps pushing past the top edge.
 */
import { type RefObject, useCallback, useEffect } from 'react';
import {
  detectUserScrollUpDecision,
  touchMoveDecision,
  wheelScrollDecision,
} from './transcript-scroll-policy.ts';
import type { TranscriptViewportStore } from './transcript-viewport-store.ts';

export interface TranscriptScrollInputDeps {
  readonly store: TranscriptViewportStore;
  readonly scrollerRef: RefObject<HTMLDivElement | null>;
  readonly cancelJump: () => void;
  readonly cancelUserScroll: () => void;
  readonly cancelAnchorSettle: () => void;
  readonly hasOlder: boolean;
  readonly loadingOlder: boolean;
  readonly onLoadOlderAtTop: () => void;
}

export function useTranscriptScrollInput({
  store,
  scrollerRef,
  cancelJump,
  cancelUserScroll,
  cancelAnchorSettle,
  hasOlder,
  loadingOlder,
  onLoadOlderAtTop,
}: TranscriptScrollInputDeps): void {
  const handleWheel = useCallback(
    (event: WheelEvent): void => {
      cancelAnchorSettle();
      cancelUserScroll();
      const node = scrollerRef.current;
      const scrollTop = node === null ? Number.POSITIVE_INFINITY : node.scrollTop;
      const decision = wheelScrollDecision({
        deltaY: event.deltaY,
        scrollTop,
        hasOlder,
        loadingOlder,
      });
      if (decision.unpins) {
        store.setAutoFollow(false);
        // At the top the scroller cannot move further, so no scroll event will
        // fire; a continued upward wheel gesture pages in the next older block.
        if (decision.requestsOlder) onLoadOlderAtTop();
      }
    },
    [cancelAnchorSettle, cancelUserScroll, hasOlder, loadingOlder, onLoadOlderAtTop, scrollerRef, store],
  );

  const handleTouchStart = useCallback(
    (event: TouchEvent): void => {
      const touch = event.touches[0];
      store.setTouchStartY(touch === undefined ? null : touch.clientY);
      cancelAnchorSettle();
      cancelUserScroll();
    },
    [cancelAnchorSettle, cancelUserScroll, store],
  );

  const handleTouchMove = useCallback(
    (event: TouchEvent): void => {
      cancelAnchorSettle();
      cancelUserScroll();
      const touch = event.touches[0];
      const startY = store.getTouchStartY();
      const deltaFromStart = touch !== undefined && startY !== null ? touch.clientY - startY : 0;
      const node = scrollerRef.current;
      const scrollTop = node === null ? Number.POSITIVE_INFINITY : node.scrollTop;
      const decision = touchMoveDecision({
        deltaFromStart,
        scrollTop,
        hasOlder,
        loadingOlder,
      });
      if (decision.unpins) {
        store.setAutoFollow(false);
        if (decision.requestsOlder) onLoadOlderAtTop();
      }
    },
    [cancelAnchorSettle, cancelUserScroll, hasOlder, loadingOlder, onLoadOlderAtTop, scrollerRef, store],
  );

  useEffect(() => {
    const node = scrollerRef.current;
    if (node === null) return cancelUserScroll;
    node.addEventListener('touchstart', handleTouchStart, { passive: true });
    node.addEventListener('touchmove', handleTouchMove, { passive: true });
    node.addEventListener('wheel', handleWheel, { passive: true });
    node.addEventListener('mousedown', cancelJump);
    return () => {
      cancelUserScroll();
      node.removeEventListener('touchstart', handleTouchStart);
      node.removeEventListener('touchmove', handleTouchMove);
      node.removeEventListener('wheel', handleWheel);
      node.removeEventListener('mousedown', cancelJump);
    };
  }, [cancelJump, cancelUserScroll, handleTouchMove, handleTouchStart, handleWheel, scrollerRef]);
}

export interface DetectUserScrollUpDeps {
  readonly store: TranscriptViewportStore;
  readonly scrollerRef: RefObject<HTMLDivElement | null>;
  readonly cancelUserScroll: () => void;
}

/**
 * Catches a scrollbar/keyboard/coalesced-wheel move whose scroll event has
 * not reached React yet, so streaming growth cannot snap back to bottom.
 */
export function useDetectUserScrollUp({
  store,
  scrollerRef,
  cancelUserScroll,
}: DetectUserScrollUpDeps): () => boolean {
  return useCallback((): boolean => {
    const node = scrollerRef.current;
    if (node === null) return false;
    const decision = detectUserScrollUpDecision({
      autoFollow: store.getAutoFollow(),
      scrollTop: node.scrollTop,
      metricsScrollTop: store.getMetrics().scrollTop,
      scrollHeight: node.scrollHeight,
      clientHeight: node.clientHeight,
    });
    if (!decision) return false;
    const distance = node.scrollHeight - node.scrollTop - node.clientHeight;
    store.setAutoFollow(false);
    cancelUserScroll();
    store.updatePinnedForDistance(distance);
    return true;
  }, [cancelUserScroll, scrollerRef, store]);
}
