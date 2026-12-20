/**
 * Layout effects for the virtualized transcript: row height measurement,
 * pending programmatic focus jumps, and thread-identity anchor compensation.
 */
import type { Message } from '@dirijen/web-sdk';
import { useLayoutEffect } from 'react';
import type { RunningBackgroundTask } from './running-tasks.ts';
import { offsetForIndex, type VirtualTranscriptAdapter, type VirtualWindow } from './virtual-transcript.ts';

interface RefLike<T> {
  current: T;
}

export interface VirtualRowMeasurementDeps {
  readonly isVirtual: boolean;
  readonly messages: readonly Message[];
  readonly virtualWindow: VirtualWindow | null;
  readonly virtualBodyRef: RefLike<HTMLDivElement | null>;
  readonly virtualAdapterRef: RefLike<VirtualTranscriptAdapter | null>;
  readonly setMeasuredVersion: (updater: (value: number) => number) => void;
}

export function useVirtualRowMeasurement({
  isVirtual,
  messages,
  virtualWindow,
  virtualBodyRef,
  virtualAdapterRef,
  setMeasuredVersion,
}: VirtualRowMeasurementDeps): void {
  // Measure mounted virtual rows into the height cache (ResizeObserver), so
  // spacer geometry uses real heights once a row has been seen — including
  // the streaming tail growing and activity groups expanding/collapsing.
  const virtualRenderedKey =
    virtualWindow === null
      ? ''
      : `${virtualWindow.startIndex}:${virtualWindow.endIndex}:${messages[virtualWindow.startIndex]?.id ?? ''}:${messages[virtualWindow.endIndex - 1]?.id ?? ''}`;
  useLayoutEffect(() => {
    void virtualRenderedKey; // rendered-slice trigger for re-measuring new rows
    if (!isVirtual) return;
    const body = virtualBodyRef.current;
    const adapter = virtualAdapterRef.current;
    if (body === null || adapter === null) return;
    const rows = Array.from(body.querySelectorAll<HTMLElement>('[data-virtual-row-id]'));
    let changed = false;
    for (const row of rows) {
      const id = row.dataset['virtualRowId'];
      if (id !== undefined && adapter.recordMeasured(id, row.offsetHeight)) changed = true;
    }
    let rafId: number | null = null;
    const schedule = (): void => {
      if (rafId !== null || typeof requestAnimationFrame !== 'function') return;
      rafId = requestAnimationFrame(() => {
        rafId = null;
        setMeasuredVersion((value) => value + 1);
      });
    };
    if (changed) schedule();
    const cleanupTimers = (): void => {
      if (rafId !== null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(rafId);
      rafId = null;
    };
    if (typeof ResizeObserver === 'undefined') return cleanupTimers;
    const observer = new ResizeObserver((entries) => {
      let any = false;
      for (const entry of entries) {
        const target = entry.target;
        if (target instanceof HTMLElement) {
          const id = target.dataset['virtualRowId'];
          if (id !== undefined && adapter.recordMeasured(id, target.offsetHeight)) any = true;
        }
      }
      if (any) schedule();
    });
    for (const row of rows) observer.observe(row);
    return () => {
      observer.disconnect();
      cleanupTimers();
    };
  }, [isVirtual, setMeasuredVersion, virtualAdapterRef, virtualBodyRef, virtualRenderedKey]);
}

export interface PendingVirtualFocusDeps {
  readonly isVirtual: boolean;
  readonly virtualWindow: VirtualWindow | null;
  readonly messages: readonly Message[];
  readonly scrollerRef: RefLike<HTMLDivElement | null>;
  readonly pendingTaskJumpRef: RefLike<RunningBackgroundTask | null>;
  readonly pendingFocusMessageIdRef: RefLike<string | null>;
  readonly autoFollowRef: RefLike<boolean>;
  readonly virtualScrollRef: RefLike<{ scrollTop: number; viewportHeight: number }>;
  readonly effectiveHeightsRef: RefLike<readonly number[]>;
  readonly jumpToTask: (task: RunningBackgroundTask) => void;
  readonly updateVirtualFocus: (next: { index: number; nonce: number } | null) => void;
  readonly updateVirtualScroll: (next: { scrollTop: number; viewportHeight: number }) => void;
}

export function usePendingVirtualFocus({
  isVirtual,
  virtualWindow,
  messages,
  scrollerRef,
  pendingTaskJumpRef,
  pendingFocusMessageIdRef,
  autoFollowRef,
  virtualScrollRef,
  effectiveHeightsRef,
  jumpToTask,
  updateVirtualFocus,
  updateVirtualScroll,
}: PendingVirtualFocusDeps): void {
  // Pending programmatic jumps (scroll-to-message / background task) whose
  // target was unmounted: the focus window has now mounted it, so scroll
  // exactly, then hand the anchor back to plain scroll position.
  useLayoutEffect(() => {
    if (!isVirtual || virtualWindow === null) return;
    const scroller = scrollerRef.current;
    if (scroller === null) return;
    const settleFocusAnchor = (messageId: string): void => {
      const index = messages.findIndex((message) => message.id === messageId);
      updateVirtualFocus(null);
      if (index >= 0) {
        const viewportHeight = virtualScrollRef.current.viewportHeight;
        updateVirtualScroll({
          scrollTop: Math.max(0, offsetForIndex(effectiveHeightsRef.current, index) - viewportHeight / 2),
          viewportHeight,
        });
      }
    };
    if (pendingTaskJumpRef.current !== null) {
      const task = pendingTaskJumpRef.current;
      const row = scroller.querySelector(`[data-message-id="${CSS.escape(task.messageId)}"]`);
      if (row instanceof HTMLElement) {
        pendingTaskJumpRef.current = null;
        jumpToTask(task);
        settleFocusAnchor(task.messageId);
      }
      return;
    }
    const pendingId = pendingFocusMessageIdRef.current;
    if (pendingId !== null) {
      const row = scroller.querySelector(`[data-message-id="${CSS.escape(pendingId)}"]`);
      if (row instanceof HTMLElement) {
        pendingFocusMessageIdRef.current = null;
        autoFollowRef.current = false;
        row.scrollIntoView({ behavior: 'smooth', block: 'center' });
        settleFocusAnchor(pendingId);
      }
    }
  }, [
    autoFollowRef,
    effectiveHeightsRef,
    isVirtual,
    jumpToTask,
    messages,
    pendingFocusMessageIdRef,
    pendingTaskJumpRef,
    scrollerRef,
    updateVirtualFocus,
    updateVirtualScroll,
    virtualScrollRef,
    virtualWindow,
  ]);
}

export interface VirtualTrackAnchorDeps {
  readonly isVirtual: boolean;
  readonly messages: readonly Message[];
  readonly prevVirtualTrackRef: RefLike<{ firstId: string | null; wasVirtual: boolean }>;
  readonly scrollerRef: RefLike<HTMLDivElement | null>;
  readonly virtualBodyRef: RefLike<HTMLDivElement | null>;
  readonly virtualScrollRef: RefLike<{ scrollTop: number; viewportHeight: number }>;
  readonly virtualStartFloorRef: RefLike<number | null>;
  readonly virtualFocusRef: RefLike<{ index: number; nonce: number } | null>;
  readonly effectiveHeightsRef: RefLike<readonly number[]>;
  readonly pendingFocusMessageIdRef: RefLike<string | null>;
  readonly pendingTaskJumpRef: RefLike<RunningBackgroundTask | null>;
  readonly autoFollowRef: RefLike<boolean>;
  readonly updateVirtualFocus: (next: { index: number; nonce: number } | null) => void;
  readonly updateVirtualScroll: (next: { scrollTop: number; viewportHeight: number }) => void;
  readonly updateVirtualStartFloor: (next: number | null) => void;
}

export function useVirtualTrackAnchor({
  isVirtual,
  messages,
  prevVirtualTrackRef,
  scrollerRef,
  virtualBodyRef,
  virtualScrollRef,
  virtualStartFloorRef,
  virtualFocusRef,
  effectiveHeightsRef,
  pendingFocusMessageIdRef,
  pendingTaskJumpRef,
  autoFollowRef,
  updateVirtualFocus,
  updateVirtualScroll,
  updateVirtualStartFloor,
}: VirtualTrackAnchorDeps): void {
  // Thread identity changes while virtualized: prepended older pages shift
  // every index (compensate scrollTop + anchors by the prepended height so
  // the reading position is stable); a different first message is a thread
  // switch (restart pinned to the tail). Crossing the threshold upward
  // adopts the current DOM scroll position as the anchor instead of jumping.
  useLayoutEffect(() => {
    const track = prevVirtualTrackRef.current;
    const firstId = messages[0]?.id ?? null;
    const becameVirtual = isVirtual && !track.wasVirtual;
    if (becameVirtual && !autoFollowRef.current) {
      const node = scrollerRef.current;
      const body = virtualBodyRef.current;
      if (node !== null && body !== null) {
        const relativeTop = node.getBoundingClientRect().top - body.getBoundingClientRect().top;
        updateVirtualScroll({
          scrollTop: Math.max(0, relativeTop),
          viewportHeight: node.clientHeight > 0 ? node.clientHeight : virtualScrollRef.current.viewportHeight,
        });
      }
      track.firstId = firstId;
      track.wasVirtual = true;
      return;
    }
    track.wasVirtual = isVirtual;
    if (!isVirtual) {
      track.firstId = firstId;
      return;
    }
    if (track.firstId === null || track.firstId === firstId) {
      track.firstId = firstId;
      return;
    }
    const prepended = messages.findIndex((message) => message.id === track.firstId);
    if (prepended > 0) {
      let delta = 0;
      const heights = effectiveHeightsRef.current;
      for (let i = 0; i < prepended && i < heights.length; i += 1) delta += heights[i] ?? 0;
      const node = scrollerRef.current;
      if (node !== null && delta > 0) node.scrollTop += delta;
      updateVirtualScroll({
        scrollTop: virtualScrollRef.current.scrollTop + delta,
        viewportHeight: virtualScrollRef.current.viewportHeight,
      });
      if (virtualStartFloorRef.current !== null) {
        updateVirtualStartFloor(virtualStartFloorRef.current + prepended);
      }
      if (virtualFocusRef.current !== null) {
        updateVirtualFocus({
          index: virtualFocusRef.current.index + prepended,
          nonce: virtualFocusRef.current.nonce,
        });
      }
    } else {
      autoFollowRef.current = true;
      pendingFocusMessageIdRef.current = null;
      pendingTaskJumpRef.current = null;
      updateVirtualFocus(null);
      updateVirtualStartFloor(null);
      updateVirtualScroll({ scrollTop: 0, viewportHeight: virtualScrollRef.current.viewportHeight });
    }
    track.firstId = firstId;
  }, [
    autoFollowRef,
    effectiveHeightsRef,
    isVirtual,
    messages,
    pendingFocusMessageIdRef,
    pendingTaskJumpRef,
    prevVirtualTrackRef,
    scrollerRef,
    updateVirtualFocus,
    updateVirtualScroll,
    updateVirtualStartFloor,
    virtualBodyRef,
    virtualFocusRef,
    virtualScrollRef,
    virtualStartFloorRef,
  ]);
}
