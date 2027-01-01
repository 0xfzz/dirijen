/**
 * Layout-follow effects for the transcript scroller: keep pinned to the bottom
 * across height/viewport changes and on first paint of a loaded thread.
 */
import { type RefObject, useEffect } from 'react';
import { useFollowWhileEditing } from '../hooks/use-follow-while-editing.ts';
import { pinnedForDistance } from './transcript-scroll-policy.ts';
import { distanceFromBottom } from './transcript-view-types.ts';
import type { TranscriptViewportStore } from './transcript-viewport-store.ts';

export interface TranscriptLayoutFollowDeps {
  readonly loading: boolean;
  readonly innerRef: RefObject<HTMLDivElement | null>;
  readonly scrollerRef: RefObject<HTMLDivElement | null>;
  readonly store: TranscriptViewportStore;
  readonly detectUserScrollUp: () => boolean;
  readonly scheduleLayoutSnap: () => void;
  readonly syncVirtualWindowFromScroll: (node: HTMLElement) => void;
  readonly snapToBottom: () => void;
}

export function useTranscriptLayoutFollow({
  loading,
  innerRef,
  scrollerRef,
  store,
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
      if (store.getIsVirtual()) syncVirtualWindowFromScroll(node);
      if (detectUserScrollUp()) return;
      if (store.getAutoFollow()) {
        scheduleLayoutSnap();
        return;
      }
      const nextPinned = pinnedForDistance(distanceFromBottom(node));
      if (store.getPinned() !== nextPinned) store.setPinned(nextPinned);
      store.setMetrics(node.scrollTop, node.clientHeight, node.scrollHeight);
    });
    if (inner !== null) observer.observe(inner);
    if (scroller !== null) observer.observe(scroller);
    return () => observer.disconnect();
  }, [detectUserScrollUp, innerRef, scheduleLayoutSnap, scrollerRef, store, syncVirtualWindowFromScroll]);

  useFollowWhileEditing({ scrollerRef, store, follow: snapToBottom });

  // The first paint of a loaded thread should start at the bottom.
  useEffect(() => {
    if (!loading && store.getAutoFollow() && !detectUserScrollUp()) {
      snapToBottom();
      const node = scrollerRef.current;
      if (node !== null) store.setScrollBox(node.clientHeight, node.scrollHeight);
    }
  }, [detectUserScrollUp, loading, scrollerRef, snapToBottom, store]);
}
