/**
 * DOM adapter for virtual transcript scroll sync. Reads the scroller/body rects
 * and hands the relative viewport position to the viewport store; no viewport
 * state or React mirrors live here.
 */
import { type RefObject, useCallback } from 'react';
import type { TranscriptViewportStore } from './transcript-viewport-store.ts';

export function useVirtualTranscriptSync({
  store,
  virtualBodyRef,
}: {
  readonly store: TranscriptViewportStore;
  readonly virtualBodyRef: RefObject<HTMLDivElement | null>;
}): (node: HTMLElement) => void {
  return useCallback(
    (node: HTMLElement): void => {
      const body = virtualBodyRef.current;
      let relativeTop = node.scrollTop;
      if (body !== null) {
        relativeTop = node.getBoundingClientRect().top - body.getBoundingClientRect().top;
      }
      const viewportHeight = node.clientHeight > 0 ? node.clientHeight : store.getVirtualViewportHeight();
      store.syncVirtualScrollFromMetrics({
        scrollTop: Math.max(0, relativeTop),
        viewportHeight,
      });
    },
    [store, virtualBodyRef],
  );
}
