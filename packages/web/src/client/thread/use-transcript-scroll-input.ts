/**
 * Transcript scroll gesture listeners: wheel/touch unpin and page older history
 * when the reader keeps pushing past the top edge.
 */
import { useCallback, useEffect, useRef } from 'react';
import {
  detectUserScrollUpDecision,
  pinnedForDistance,
  touchMoveClearsRevealOlderAtTop,
  touchMoveDecision,
  wheelClearsRevealOlderAtTop,
  wheelScrollDecision,
} from './transcript-scroll-policy.ts';

interface RefLike<T> {
  current: T;
}

export interface TranscriptScrollInputDeps {
  readonly scrollerRef: RefLike<HTMLDivElement | null>;
  readonly autoFollowRef: RefLike<boolean>;
  readonly revealOlderAtTopRef: RefLike<boolean>;
  readonly cancelJump: () => void;
  readonly cancelUserScroll: () => void;
  readonly hasOlder: boolean;
  readonly loadingOlder: boolean;
  readonly onLoadOlderAtTop: () => void;
}

export function useTranscriptScrollInput({
  scrollerRef,
  autoFollowRef,
  revealOlderAtTopRef,
  cancelJump,
  cancelUserScroll,
  hasOlder,
  loadingOlder,
  onLoadOlderAtTop,
}: TranscriptScrollInputDeps): void {
  const touchStartYRef = useRef<number | null>(null);

  const handleWheel = useCallback(
    (event: WheelEvent): void => {
      cancelUserScroll();
      const node = scrollerRef.current;
      const scrollTop = node === null ? Number.POSITIVE_INFINITY : node.scrollTop;
      if (wheelClearsRevealOlderAtTop({ deltaY: event.deltaY, scrollTop })) {
        revealOlderAtTopRef.current = false;
      }
      const decision = wheelScrollDecision({
        deltaY: event.deltaY,
        scrollTop,
        hasOlder,
        loadingOlder,
      });
      if (decision.unpins) {
        autoFollowRef.current = false;
        // At the top the scroller cannot move further, so no scroll event will
        // fire; a continued upward wheel gesture pages in the next older block.
        if (decision.requestsOlder) onLoadOlderAtTop();
      }
    },
    [
      autoFollowRef,
      cancelUserScroll,
      hasOlder,
      loadingOlder,
      onLoadOlderAtTop,
      revealOlderAtTopRef,
      scrollerRef,
    ],
  );

  const handleTouchStart = useCallback(
    (event: TouchEvent): void => {
      const touch = event.touches[0];
      touchStartYRef.current = touch === undefined ? null : touch.clientY;
      cancelUserScroll();
    },
    [cancelUserScroll],
  );

  const handleTouchMove = useCallback(
    (event: TouchEvent): void => {
      cancelUserScroll();
      const touch = event.touches[0];
      const startY = touchStartYRef.current;
      const deltaFromStart = touch !== undefined && startY !== null ? touch.clientY - startY : 0;
      const node = scrollerRef.current;
      const scrollTop = node === null ? Number.POSITIVE_INFINITY : node.scrollTop;
      if (touchMoveClearsRevealOlderAtTop({ deltaFromStart, scrollTop })) {
        revealOlderAtTopRef.current = false;
      }
      const decision = touchMoveDecision({
        deltaFromStart,
        scrollTop,
        hasOlder,
        loadingOlder,
      });
      if (decision.unpins) {
        autoFollowRef.current = false;
        if (decision.requestsOlder) onLoadOlderAtTop();
      }
    },
    [
      autoFollowRef,
      cancelUserScroll,
      hasOlder,
      loadingOlder,
      onLoadOlderAtTop,
      revealOlderAtTopRef,
      scrollerRef,
    ],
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
  readonly scrollerRef: RefLike<HTMLDivElement | null>;
  readonly autoFollowRef: RefLike<boolean>;
  readonly pinnedRef: RefLike<boolean>;
  readonly setPinned: (value: boolean) => void;
  readonly metricsRef: RefLike<{ scrollTop: number; clientHeight: number; scrollHeight: number }>;
  readonly cancelUserScroll: () => void;
}

/**
 * Catches a scrollbar/keyboard/coalesced-wheel move whose scroll event has
 * not reached React yet, so streaming growth cannot snap back to bottom.
 */
export function useDetectUserScrollUp({
  scrollerRef,
  autoFollowRef,
  pinnedRef,
  setPinned,
  metricsRef,
  cancelUserScroll,
}: DetectUserScrollUpDeps): () => boolean {
  return useCallback((): boolean => {
    const node = scrollerRef.current;
    if (node === null) return false;
    const decision = detectUserScrollUpDecision({
      autoFollow: autoFollowRef.current,
      scrollTop: node.scrollTop,
      metricsScrollTop: metricsRef.current.scrollTop,
      scrollHeight: node.scrollHeight,
      clientHeight: node.clientHeight,
    });
    if (!decision) return false;
    const distance = node.scrollHeight - node.scrollTop - node.clientHeight;
    autoFollowRef.current = false;
    cancelUserScroll();
    const nextPinned = pinnedForDistance(distance);
    if (pinnedRef.current !== nextPinned) {
      pinnedRef.current = nextPinned;
      setPinned(nextPinned);
    }
    return true;
  }, [autoFollowRef, cancelUserScroll, metricsRef, pinnedRef, scrollerRef, setPinned]);
}
