/**
 * Layout effects for the virtualized transcript: row height measurement,
 * pending programmatic focus jumps, and thread-identity anchor compensation.
 */
import type { Message } from '@dirijen/web-sdk';
import { useCallback, useLayoutEffect, useRef } from 'react';
import type { RunningBackgroundTask } from './running-tasks.ts';
import {
  captureScrollAnchor,
  focusSettleScrollTop,
  planAnchorRestore,
  prependedCount,
  type ScrollAnchorSnapshot,
  shouldSuppressAnchor,
} from './transcript-anchor.ts';
import { shouldRevealOlderAtTop } from './transcript-scroll-policy.ts';
import type { VirtualTranscriptAdapter, VirtualWindow } from './virtual-transcript.ts';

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
    if (changed) {
      // Apply measurements in the same commit so the next virtual geometry
      // calculation cannot disagree with the mounted DOM heights.
      setMeasuredVersion((value) => value + 1);
    }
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
          scrollTop: focusSettleScrollTop(effectiveHeightsRef.current, index, viewportHeight),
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

export interface TranscriptScrollAnchorDeps {
  readonly isVirtual: boolean;
  readonly messages: readonly Message[];
  readonly effectiveHeights: readonly number[];
  readonly scrollerRef: RefLike<HTMLDivElement | null>;
  readonly virtualBodyRef: RefLike<HTMLDivElement | null>;
  readonly autoFollowRef: RefLike<boolean>;
  readonly jumpingRef: RefLike<boolean>;
  readonly pendingExpandHeightRef: RefLike<number | null>;
  readonly pendingFocusMessageIdRef: RefLike<string | null>;
  readonly pendingTaskJumpRef: RefLike<RunningBackgroundTask | null>;
  readonly virtualFocusRef: RefLike<{ index: number; nonce: number } | null>;
  readonly suppressAnchorRef: RefLike<boolean>;
  readonly revealOlderAtTopRef: RefLike<boolean>;
  readonly syncVirtualWindowFromScroll: (node: HTMLElement) => void;
  readonly updateVirtualStartFloor: (next: number | null) => void;
}

interface ScrollAnchorSnapshotInternal extends ScrollAnchorSnapshot {}

/**
 * Preserve the reading position across virtual-row measurement, older-page
 * prepends, and earlier-controls height changes. Auto-follow and programmatic
 * jumps intentionally bypass this and own the scroll position themselves.
 */
export function useTranscriptScrollAnchor({
  isVirtual,
  messages,
  effectiveHeights,
  scrollerRef,
  virtualBodyRef,
  autoFollowRef,
  jumpingRef,
  pendingExpandHeightRef,
  pendingFocusMessageIdRef,
  pendingTaskJumpRef,
  virtualFocusRef,
  suppressAnchorRef,
  revealOlderAtTopRef,
  syncVirtualWindowFromScroll,
  updateVirtualStartFloor,
}: TranscriptScrollAnchorDeps): () => void {
  const anchorRef = useRef<ScrollAnchorSnapshotInternal | null>(null);
  const prevVirtualRef = useRef(isVirtual);
  const prevFirstIdRef = useRef<string | null>(messages[0]?.id ?? null);

  const captureAnchor = useCallback((): void => {
    const node = scrollerRef.current;
    if (node === null || autoFollowRef.current || messages.length === 0) {
      anchorRef.current = null;
      return;
    }
    const scrollerRect = node.getBoundingClientRect();
    const scrollerTop = scrollerRect.top;
    const scrollerBottom = scrollerTop + node.clientHeight;
    const body = isVirtual ? virtualBodyRef.current : null;
    if (isVirtual && (body === null || effectiveHeights.length === 0)) {
      anchorRef.current = null;
      return;
    }
    // Keep model coordinates unclamped: the virtual body starts below the
    // controls/padding, so a viewport at scrollTop 0 has a negative model top.
    const bodyTop = body === null ? null : scrollerTop - body.getBoundingClientRect().top;
    const rows = Array.from(node.querySelectorAll<HTMLElement>('[data-message-id]')).map((row) => {
      const rect = row.getBoundingClientRect();
      return { id: row.dataset['messageId'], top: rect.top, bottom: rect.bottom };
    });
    anchorRef.current = captureScrollAnchor({
      rows,
      messages,
      effectiveHeights,
      scrollerTop,
      scrollerBottom,
      bodyTop,
    });
  }, [autoFollowRef, effectiveHeights, isVirtual, messages, scrollerRef, virtualBodyRef]);

  // Runs after the main pending-expand layout effect, before pending
  // focus/task jumps and before track-anchor index updates.
  useLayoutEffect(() => {
    const node = scrollerRef.current;
    const wasVirtual = prevVirtualRef.current;
    prevVirtualRef.current = isVirtual;
    if (node === null) {
      anchorRef.current = null;
      return;
    }
    const firstId = messages[0]?.id ?? null;
    const previousFirstId = prevFirstIdRef.current;
    prevFirstIdRef.current = firstId;
    const prepended = prependedCount(messages, previousFirstId);

    if (
      shouldSuppressAnchor({
        autoFollow: autoFollowRef.current,
        jumping: jumpingRef.current,
        pendingExpandHeight: pendingExpandHeightRef.current !== null,
        pendingFocusMessageId: pendingFocusMessageIdRef.current !== null,
        pendingTaskJump: pendingTaskJumpRef.current !== null,
        virtualFocus: virtualFocusRef.current !== null,
        suppressAnchor: suppressAnchorRef.current,
        isVirtual,
        wasVirtual,
      })
    ) {
      suppressAnchorRef.current = false;
      anchorRef.current = null;
      if (prepended > 0) updateVirtualStartFloor(null);
      return;
    }

    // A prepended page shifts row indices; any existing window floor is in
    // pre-prepend coordinates. Clearing it lets the restored scroll position
    // compute a fresh window around the reading row instead of forcing the
    // old start index (which could mount the whole new page and jump).
    if (prepended > 0) updateVirtualStartFloor(null);

    const anchor = anchorRef.current;
    const scrollerTop = node.getBoundingClientRect().top;
    const body = isVirtual ? virtualBodyRef.current : null;
    const row =
      anchor === null
        ? null
        : node.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(anchor.id)}"]`);
    const plan = planAnchorRestore({
      anchor,
      messages,
      effectiveHeights,
      scrollerTop,
      rowTop: row === null ? null : row.getBoundingClientRect().top,
      bodyTop: body === null ? null : scrollerTop - body.getBoundingClientRect().top,
      isVirtual,
      prepended,
      revealOlderAtTop: shouldRevealOlderAtTop(revealOlderAtTopRef.current, node.scrollTop),
    });
    if (plan.kind === 'reveal_top') {
      revealOlderAtTopRef.current = false;
      anchorRef.current = null;
      updateVirtualStartFloor(null);
      if (node.scrollTop !== 0) node.scrollTop = 0;
      if (isVirtual) syncVirtualWindowFromScroll(node);
      captureAnchor();
      return;
    }
    if (plan.kind === 'row') {
      node.scrollTop += plan.delta;
      if (plan.after === 'sync') {
        if (plan.sync) syncVirtualWindowFromScroll(node);
        return;
      }
      captureAnchor();
      return;
    }
    if (plan.kind === 'model') {
      node.scrollTop += plan.delta;
      syncVirtualWindowFromScroll(node);
      return;
    }
    if (plan.kind === 'sync') {
      syncVirtualWindowFromScroll(node);
      return;
    }
    captureAnchor();
  });

  return captureAnchor;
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
  pendingFocusMessageIdRef,
  pendingTaskJumpRef,
  autoFollowRef,
  updateVirtualFocus,
  updateVirtualScroll,
  updateVirtualStartFloor,
}: VirtualTrackAnchorDeps): void {
  // Thread identity changes while virtualized: prepended older pages shift
  // every index (keep the window floor/focus aligned; the scroll anchor hook
  // preserves the reading position); a different first message is a thread
  // switch (restart pinned to the tail). Crossing the threshold upward adopts
  // the current DOM scroll position as the anchor instead of jumping.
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
      // Viewport preservation lives in useTranscriptScrollAnchor (it also
      // handles height remeasurement and controls-height changes in the same
      // commit); here only keep the window floor/focus aligned to shifted rows.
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
