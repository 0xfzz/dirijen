/**
 * Virtual transcript scroll-sync callbacks, extracted from TranscriptView.
 */
import { useCallback } from 'react';
import { VISIBLE_WINDOW_STEP } from './transcript-view-types.ts';
import type { VirtualWindow } from './virtual-transcript.ts';
import { VIRTUAL_TRANSCRIPT_OVERSCAN } from './virtual-transcript.ts';

interface RefLike<T> {
  current: T;
}

export interface VirtualTranscriptSyncDeps {
  readonly virtualScrollRef: RefLike<{ scrollTop: number; viewportHeight: number }>;
  readonly virtualStartFloorRef: RefLike<number | null>;
  readonly virtualFocusRef: RefLike<{ index: number; nonce: number } | null>;
  readonly virtualBodyRef: RefLike<HTMLDivElement | null>;
  readonly windowComputerRef: RefLike<{
    compute(input: {
      count: number;
      heights: readonly number[];
      scrollTop: number;
      viewportHeight: number;
      overscan: number;
      startFloor?: number;
    }): VirtualWindow;
  } | null>;
  readonly autoFollowRef: RefLike<boolean>;
  readonly effectiveHeightsRef: RefLike<readonly number[]>;
  readonly virtualWindowRef: RefLike<VirtualWindow | null>;
  readonly setVirtualScroll: (value: { scrollTop: number; viewportHeight: number }) => void;
  readonly setVirtualStartFloor: (value: number | null) => void;
  readonly setVirtualFocus: (value: { index: number; nonce: number } | null) => void;
}

export function useVirtualTranscriptSync(deps: VirtualTranscriptSyncDeps) {
  const {
    virtualScrollRef,
    virtualStartFloorRef,
    virtualFocusRef,
    virtualBodyRef,
    windowComputerRef,
    autoFollowRef,
    effectiveHeightsRef,
    virtualWindowRef,
    setVirtualScroll,
    setVirtualStartFloor,
    setVirtualFocus,
  } = deps;
  const updateVirtualScroll = useCallback(
    (next: { scrollTop: number; viewportHeight: number }): void => {
      virtualScrollRef.current = next;
      setVirtualScroll(next);
    },
    [setVirtualScroll, virtualScrollRef],
  );
  const updateVirtualStartFloor = useCallback(
    (next: number | null): void => {
      virtualStartFloorRef.current = next;
      setVirtualStartFloor(next);
    },
    [setVirtualStartFloor, virtualStartFloorRef],
  );
  const updateVirtualFocus = useCallback(
    (next: { index: number; nonce: number } | null): void => {
      virtualFocusRef.current = next;
      setVirtualFocus(next);
    },
    [setVirtualFocus, virtualFocusRef],
  );

  /**
   * Recompute the mounted slice from the live scroll position (relative to
   * the virtual body, whose rect accounts for the buttons/slots above it).
   * The ref mirror updates on every scroll event; state only changes when
   * the window itself changes, so steady scrolling does not re-render.
   * Approaching the mounted window's top expands the start floor upward
   * ("show earlier" while scrolling), bounded by clearing the floor once
   * the scroll window has moved well past it.
   */
  const syncVirtualWindowFromScroll = useCallback(
    (node: HTMLElement): void => {
      const body = virtualBodyRef.current;
      let relativeTop = node.scrollTop;
      if (body !== null) {
        relativeTop = node.getBoundingClientRect().top - body.getBoundingClientRect().top;
      }
      const viewportHeight =
        node.clientHeight > 0 ? node.clientHeight : virtualScrollRef.current.viewportHeight;
      const scrollTop = Math.max(0, relativeTop);
      virtualScrollRef.current = { scrollTop, viewportHeight };
      const heights = effectiveHeightsRef.current;
      if (heights.length === 0) return;
      const computer = windowComputerRef.current;
      if (computer === null) return;

      const rendered = virtualWindowRef.current;
      let probe: VirtualWindow | undefined;
      if (
        rendered !== null &&
        rendered.startIndex > 0 &&
        scrollTop - rendered.topSpacerPx < 240 &&
        !autoFollowRef.current
      ) {
        virtualStartFloorRef.current = Math.max(0, rendered.startIndex - VISIBLE_WINDOW_STEP);
      } else if (virtualStartFloorRef.current !== null) {
        // Probe without the floor (cached offsets: a binary search, no O(n)
        // rebuild). If the floor clears, this probe *is* the desired window.
        probe = computer.compute({
          count: heights.length,
          heights,
          scrollTop,
          viewportHeight,
          overscan: VIRTUAL_TRANSCRIPT_OVERSCAN,
        });
        if (probe.startIndex > virtualStartFloorRef.current + VISIBLE_WINDOW_STEP * 2) {
          virtualStartFloorRef.current = null;
        }
      }

      const desired =
        probe !== undefined && virtualStartFloorRef.current === null
          ? probe
          : computer.compute({
              count: heights.length,
              heights,
              scrollTop,
              viewportHeight,
              overscan: VIRTUAL_TRANSCRIPT_OVERSCAN,
              ...(virtualStartFloorRef.current !== null ? { startFloor: virtualStartFloorRef.current } : {}),
            });
      if (
        rendered === null ||
        desired.startIndex !== rendered.startIndex ||
        desired.endIndex !== rendered.endIndex ||
        desired.topSpacerPx !== rendered.topSpacerPx ||
        desired.bottomSpacerPx !== rendered.bottomSpacerPx
      ) {
        setVirtualStartFloor(virtualStartFloorRef.current);
        setVirtualScroll({ scrollTop, viewportHeight });
      }
    },
    [
      effectiveHeightsRef.current,
      virtualWindowRef.current,
      windowComputerRef.current,
      virtualScrollRef.current.viewportHeight,
      virtualStartFloorRef.current,
      virtualScrollRef,
      setVirtualStartFloor,
      setVirtualScroll,
      virtualBodyRef.current,
      virtualStartFloorRef,
      autoFollowRef.current,
    ],
  );

  return {
    updateVirtualScroll,
    updateVirtualStartFloor,
    updateVirtualFocus,
    syncVirtualWindowFromScroll,
  };
}
