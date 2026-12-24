/**
 * Layout-follow effects for the transcript scroller: keep pinned to the bottom
 * across height/viewport changes and on first paint of a loaded thread.
 */
import { useEffect } from 'react';
import { pinnedForDistance } from './transcript-scroll-policy.ts';
import { distanceFromBottom } from './transcript-view-types.ts';

interface RefLike<T> {
  current: T;
}

export interface TranscriptLayoutFollowDeps {
  readonly loading: boolean;
  readonly innerRef: RefLike<HTMLDivElement | null>;
  readonly scrollerRef: RefLike<HTMLDivElement | null>;
  readonly autoFollowRef: RefLike<boolean>;
  readonly pinnedRef: RefLike<boolean>;
  readonly isVirtualRef: RefLike<boolean>;
  readonly metricsRef: RefLike<{ scrollTop: number; clientHeight: number; scrollHeight: number }>;
  readonly scrollBoxRef: RefLike<{ clientHeight: number; scrollHeight: number }>;
  readonly setPinned: (value: boolean) => void;
  readonly detectUserScrollUp: () => boolean;
  readonly scheduleLayoutSnap: () => void;
  readonly syncVirtualWindowFromScroll: (node: HTMLElement) => void;
  readonly snapToBottom: () => void;
}

export function useTranscriptLayoutFollow({
  loading,
  innerRef,
  scrollerRef,
  autoFollowRef,
  pinnedRef,
  isVirtualRef,
  metricsRef,
  scrollBoxRef,
  setPinned,
  detectUserScrollUp,
  scheduleLayoutSnap,
  syncVirtualWindowFromScroll,
  snapToBottom,
}: TranscriptLayoutFollowDeps): void {
  // Keep pinned when async blocks, pane switches, or viewport/keyboard resizes change transcript height.
  useEffect(() => {
    const inner = innerRef.current;
    const scroller = scrollerRef.current;
    if ((inner === null && scroller === null) || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      const node = scrollerRef.current;
      if (node === null) return;
      if (isVirtualRef.current) syncVirtualWindowFromScroll(node);
      if (detectUserScrollUp()) return;
      if (autoFollowRef.current) {
        scheduleLayoutSnap();
        return;
      }
      const nextPinned = pinnedForDistance(distanceFromBottom(node));
      if (pinnedRef.current !== nextPinned) {
        pinnedRef.current = nextPinned;
        setPinned(nextPinned);
      }
      metricsRef.current = {
        scrollTop: node.scrollTop,
        clientHeight: node.clientHeight,
        scrollHeight: node.scrollHeight,
      };
    });
    if (inner !== null) observer.observe(inner);
    if (scroller !== null) observer.observe(scroller);
    return () => observer.disconnect();
  }, [
    autoFollowRef,
    detectUserScrollUp,
    innerRef,
    isVirtualRef,
    metricsRef,
    pinnedRef,
    scheduleLayoutSnap,
    scrollerRef,
    setPinned,
    syncVirtualWindowFromScroll,
  ]);

  // The first paint of a loaded thread should start at the bottom.
  useEffect(() => {
    if (!loading && autoFollowRef.current && !detectUserScrollUp()) {
      snapToBottom();
      const node = scrollerRef.current;
      if (node !== null) {
        scrollBoxRef.current = { clientHeight: node.clientHeight, scrollHeight: node.scrollHeight };
      }
    }
  }, [autoFollowRef, detectUserScrollUp, loading, scrollBoxRef, scrollerRef, snapToBottom]);
}
