/**
 * Layout effects for the virtualized transcript: row height measurement,
 * pending programmatic focus jumps, and thread-identity anchor compensation.
 * All viewport/anchor state lives in the shared TranscriptViewportStore; only
 * DOM handles are passed by ref.
 */
import type { Message } from '@dirijen/web-sdk';
import { type RefObject, useCallback, useEffect, useLayoutEffect } from 'react';
import type { RunningBackgroundTask } from './running-tasks.ts';
import {
  ANCHOR_SETTLE_MAX_FRAMES,
  captureScrollAnchor,
  focusSettleScrollTop,
  type PrependRevealRequest,
  planAnchorRestore,
  prependedCount,
  revealAnchorSnapshot,
  revealRowViewOffset,
  shouldSuppressAnchor,
} from './transcript/anchor.ts';
import { FALLBACK_VIEWPORT_HEIGHT_PX } from './transcript-view-types.ts';
import type { TranscriptViewportStore } from './transcript-viewport-store.ts';
import type { VirtualWindow } from './virtual-transcript.ts';
import { offsetForIndex } from './virtual-transcript.ts';

export interface VirtualRowMeasurementDeps {
  readonly store: TranscriptViewportStore;
  readonly isVirtual: boolean;
  readonly messages: readonly Message[];
  readonly virtualWindow: VirtualWindow | null;
  readonly virtualBodyRef: RefObject<HTMLDivElement | null>;
}

export function useVirtualRowMeasurement({
  store,
  isVirtual,
  messages,
  virtualWindow,
  virtualBodyRef,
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
    if (body === null) return;
    const rows = Array.from(body.querySelectorAll<HTMLElement>('[data-virtual-row-id]'));
    let changed = false;
    for (const row of rows) {
      const id = row.dataset['virtualRowId'];
      if (id !== undefined && store.recordMeasured(id, row.offsetHeight)) changed = true;
    }
    let rafId: number | null = null;
    let settleTimer: number | null = null;
    let activeDisclosureTransitions = 0;
    const commit = (): void => {
      if (rafId !== null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
      if (settleTimer !== null) {
        window.clearTimeout(settleTimer);
        settleTimer = null;
      }
      store.updateMeasuredVersion((value) => value + 1);
    };
    const schedule = (): void => {
      if (activeDisclosureTransitions > 0) {
        // Coalesce per-frame ResizeObserver ticks from animating disclosures
        // into one commit on transitionend (with a bounded fallback timer).
        if (settleTimer !== null) window.clearTimeout(settleTimer);
        settleTimer = window.setTimeout(commit, 240);
        return;
      }
      if (rafId !== null || typeof requestAnimationFrame !== 'function') return;
      rafId = requestAnimationFrame(() => {
        rafId = null;
        store.updateMeasuredVersion((value) => value + 1);
      });
    };
    const isDisclosureTransition = (event: TransitionEvent): boolean =>
      event.propertyName === 'grid-template-rows' &&
      event.target instanceof HTMLElement &&
      event.target.classList.contains('ui-collapsible-animated');
    const onTransitionStart = (event: TransitionEvent): void => {
      if (!isDisclosureTransition(event)) return;
      activeDisclosureTransitions += 1;
    };
    const onTransitionFinish = (event: TransitionEvent): void => {
      if (!isDisclosureTransition(event)) return;
      activeDisclosureTransitions = Math.max(0, activeDisclosureTransitions - 1);
      if (activeDisclosureTransitions === 0) commit();
    };
    body.addEventListener('transitionstart', onTransitionStart, true);
    body.addEventListener('transitionend', onTransitionFinish, true);
    body.addEventListener('transitioncancel', onTransitionFinish, true);
    if (changed) {
      // Apply measurements in the same commit so the next virtual geometry
      // calculation cannot disagree with the mounted DOM heights.
      store.updateMeasuredVersion((value) => value + 1);
    }
    const cleanupTimers = (): void => {
      body.removeEventListener('transitionstart', onTransitionStart, true);
      body.removeEventListener('transitionend', onTransitionFinish, true);
      body.removeEventListener('transitioncancel', onTransitionFinish, true);
      if (rafId !== null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(rafId);
      rafId = null;
      if (settleTimer !== null) window.clearTimeout(settleTimer);
      settleTimer = null;
    };
    if (typeof ResizeObserver === 'undefined') return cleanupTimers;
    const observer = new ResizeObserver((entries) => {
      let any = false;
      for (const entry of entries) {
        const target = entry.target;
        if (target instanceof HTMLElement) {
          const id = target.dataset['virtualRowId'];
          if (id !== undefined && store.recordMeasured(id, target.offsetHeight)) any = true;
        }
      }
      if (any) schedule();
    });
    for (const row of rows) observer.observe(row);
    return () => {
      observer.disconnect();
      cleanupTimers();
    };
  }, [isVirtual, store, virtualBodyRef, virtualRenderedKey]);
}

export interface PendingVirtualFocusDeps {
  readonly store: TranscriptViewportStore;
  readonly isVirtual: boolean;
  readonly virtualWindow: VirtualWindow | null;
  readonly messages: readonly Message[];
  readonly scrollerRef: RefObject<HTMLDivElement | null>;
  readonly jumpToTask: (task: RunningBackgroundTask) => void;
}

export function usePendingVirtualFocus({
  store,
  isVirtual,
  virtualWindow,
  messages,
  scrollerRef,
  jumpToTask,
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
      store.updateVirtualFocus(null);
      if (index >= 0) {
        const viewportHeight = store.getVirtualViewportHeight();
        store.updateVirtualScroll({
          scrollTop: focusSettleScrollTop(store.getEffectiveHeights(), index, viewportHeight),
          viewportHeight,
        });
      }
    };
    const pendingTask = store.getPendingTaskJump();
    if (pendingTask !== null) {
      const row = scroller.querySelector(`[data-message-id="${CSS.escape(pendingTask.messageId)}"]`);
      if (row instanceof HTMLElement && store.consumePendingTaskJump(pendingTask.taskId)) {
        jumpToTask(pendingTask);
        settleFocusAnchor(pendingTask.messageId);
      }
      return;
    }
    const pendingId = store.getPendingFocusMessageId();
    if (pendingId !== null) {
      const row = scroller.querySelector(`[data-message-id="${CSS.escape(pendingId)}"]`);
      if (row instanceof HTMLElement && store.consumePendingFocus(pendingId)) {
        store.setAutoFollow(false);
        row.scrollIntoView({ behavior: 'smooth', block: 'center' });
        settleFocusAnchor(pendingId);
      }
    }
  }, [isVirtual, jumpToTask, messages, scrollerRef, store, virtualWindow]);
}

export interface TranscriptScrollAnchorDeps {
  readonly store: TranscriptViewportStore;
  readonly isVirtual: boolean;
  readonly messages: readonly Message[];
  readonly effectiveHeights: readonly number[];
  readonly scrollerRef: RefObject<HTMLDivElement | null>;
  readonly virtualBodyRef: RefObject<HTMLDivElement | null>;
  readonly syncVirtualWindowFromScroll: (node: HTMLElement) => void;
}

/**
 * Preserve the reading position across virtual-row measurement, older-page
 * prepends, earlier-controls changes and disclosure toggles. Auto-follow and
 * programmatic jumps intentionally bypass this and own the scroll position
 * themselves.
 */
export function useTranscriptScrollAnchor({
  store,
  isVirtual,
  messages,
  effectiveHeights,
  scrollerRef,
  virtualBodyRef,
  syncVirtualWindowFromScroll,
}: TranscriptScrollAnchorDeps): (lock?: boolean) => void {
  const captureAnchor = useCallback(
    (lock = false): void => {
      const node = scrollerRef.current;
      if (node === null || store.getAutoFollow() || messages.length === 0) {
        store.setAnchor(null);
        return;
      }
      const scrollerRect = node.getBoundingClientRect();
      const scrollerTop = scrollerRect.top;
      const scrollerBottom = scrollerTop + node.clientHeight;
      const body = isVirtual ? virtualBodyRef.current : null;
      if (isVirtual && (body === null || effectiveHeights.length === 0)) {
        store.setAnchor(null);
        return;
      }
      // Keep model coordinates unclamped: the virtual body starts below the
      // controls/padding, so a viewport at scrollTop 0 has a negative model top.
      const bodyTop = body === null ? null : scrollerTop - body.getBoundingClientRect().top;
      const rows = Array.from(node.querySelectorAll<HTMLElement>('[data-message-id]')).map((row) => {
        const rect = row.getBoundingClientRect();
        return { id: row.dataset['messageId'], top: rect.top, bottom: rect.bottom };
      });
      store.setAnchor(
        captureScrollAnchor({
          rows,
          messages,
          effectiveHeights,
          scrollerTop,
          scrollerBottom,
          bodyTop,
        }),
        lock,
      );
    },
    [effectiveHeights, isVirtual, messages, scrollerRef, store, virtualBodyRef],
  );

  const cancelAnchorSettle = useCallback((): void => {
    store.clearAnchorSettleFrame();
    store.setAnchorSettleAttempts(0);
    store.setApplyingAnchor(null);
    store.setAnchorLock(false);
  }, [store]);

  store.registerAnchorCapture(captureAnchor);
  store.registerAnchorCancelSettle(cancelAnchorSettle);

  useEffect(() => {
    return () => {
      store.clearAnchorSettleFrame();
      store.setAnchorRestore(null);
    };
  }, [store]);

  // Non-virtual rows can still resize asynchronously (images, fonts, or an
  // ActivityGroup disclosure above the reading row). Observe the content box
  // while an anchor lock is active and restore the reading row after any such
  // layout resize.
  useEffect(() => {
    if (isVirtual) return;
    const node = scrollerRef.current;
    if (node === null || typeof ResizeObserver === 'undefined') return;
    const content = node.firstElementChild;
    if (!(content instanceof HTMLElement)) return;
    let raf: number | null = null;
    const run = (): void => {
      raf = null;
      if (!store.isAnchorLocked()) return;
      store.getAnchorRestore()?.();
    };
    const observer = new ResizeObserver(() => {
      if (raf !== null) return;
      if (typeof requestAnimationFrame === 'function') raf = requestAnimationFrame(run);
      else run();
    });
    observer.observe(content);
    return () => {
      if (raf !== null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(raf);
      observer.disconnect();
    };
  }, [isVirtual, scrollerRef, store]);

  useLayoutEffect(() => {
    const node = scrollerRef.current;
    const wasVirtual = store.getPrevAnchorVirtual();
    store.setPrevAnchorVirtual(isVirtual);
    if (node === null) {
      store.setAnchor(null);
      store.setAnchorRestore(null);
      cancelAnchorSettle();
      return;
    }
    const firstId = messages[0]?.id ?? null;
    const previousFirstId = store.getPrevAnchorFirstId();
    store.setPrevAnchorFirstId(firstId);
    const prepended = prependedCount(messages, previousFirstId);
    if (previousFirstId !== null && prepended < 0) {
      // Thread switch/rollback: the old anchor row is gone.
      store.setAnchorLock(false);
      store.setAnchor(null);
    }
    if (prepended > 0) store.setAnchorLock(true);
    if (prepended > 0 && isVirtual) {
      // Prepended rows shift every index: keep the window floor/focus aligned
      // in the new coordinate space instead of clearing them (which would
      // mount the whole inserted page on the next window computation).
      const floor = store.getVirtualStartFloor();
      if (floor !== null) store.updateVirtualStartFloor(floor + prepended);
      const focus = store.getVirtualFocus();
      if (focus !== null) {
        store.updateVirtualFocus({ index: focus.index + prepended, nonce: focus.nonce });
      }
    }

    const planNow = (): ReturnType<typeof planAnchorRestore> => {
      const scrollerTop = node.getBoundingClientRect().top;
      const body = isVirtual ? virtualBodyRef.current : null;
      const anchor = store.getAnchor();
      const row =
        anchor === null
          ? null
          : node.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(anchor.id)}"]`);
      return planAnchorRestore({
        anchor,
        messages,
        effectiveHeights,
        scrollerTop,
        rowTop: row === null ? null : row.getBoundingClientRect().top,
        bodyTop: body === null ? null : scrollerTop - body.getBoundingClientRect().top,
        isVirtual,
        prepended,
      });
    };

    // Returns true when a DOM/scroll correction was applied.
    const applyPlan = (): boolean => {
      const plan = planNow();
      const lockedAnchor = store.isAnchorLocked() ? store.getAnchor() : null;
      const keepLockedAnchor =
        lockedAnchor !== null && messages.some((message) => message.id === lockedAnchor.id);
      if (plan.kind === 'row') {
        node.scrollTop += plan.delta;
        store.setApplyingAnchor(node.scrollTop);
        if (plan.after === 'sync') {
          if (plan.sync) syncVirtualWindowFromScroll(node);
        } else if (!keepLockedAnchor) {
          captureAnchor();
        }
        return Math.abs(plan.delta) > 0.5;
      }
      if (plan.kind === 'model') {
        node.scrollTop += plan.delta;
        store.setApplyingAnchor(node.scrollTop);
        syncVirtualWindowFromScroll(node);
        return Math.abs(plan.delta) > 0.5;
      }
      if (plan.kind === 'sync') {
        syncVirtualWindowFromScroll(node);
        return false;
      }
      if (!keepLockedAnchor) captureAnchor();
      return false;
    };

    const startSettle = (): void => {
      if (typeof requestAnimationFrame !== 'function') {
        store.setAnchorSettleAttempts(0);
        return;
      }
      if (store.getAnchorSettleFrameId() !== null) return;
      if (store.getAnchorSettleAttempts() === 0) store.setAnchorSettleAttempts(1);
      const settle = (): void => {
        store.setAnchorSettleFrameId(null);
        if (store.getApplyingAnchor() === null) return;
        if (store.getAnchorSettleAttempts() >= ANCHOR_SETTLE_MAX_FRAMES) {
          store.setAnchorSettleAttempts(0);
          return;
        }
        store.setAnchorSettleAttempts(store.getAnchorSettleAttempts() + 1);
        // Keep watching through the bounded window even when a frame reports
        // no delta: async media/font/disclosure layout can settle a frame
        // later and shift rows above the anchor.
        applyPlan();
        store.setAnchorSettleFrameId(requestAnimationFrame(settle));
      };
      store.setAnchorSettleFrameId(requestAnimationFrame(settle));
    };

    store.setAnchorRestore(() => {
      if (!store.isAnchorLocked()) return;
      const changed = applyPlan();
      if (changed) startSettle();
    });

    /**
     * Explicit "Load earlier messages" / "Show earlier messages": move the
     * viewport so the boundary row (the first row of the previously shown
     * slice) sits below the top edge, revealing newly prepended/revealed rows
     * above it. Then anchor that row through measurement/layout settle.
     */
    const applyReveal = (request: PrependRevealRequest, index: number): boolean => {
      const viewportHeight = node.clientHeight > 0 ? node.clientHeight : FALLBACK_VIEWPORT_HEIGHT_PX;
      const desiredTop = revealRowViewOffset(viewportHeight);
      const scrollerRect = node.getBoundingClientRect();
      if (isVirtual) {
        const body = virtualBodyRef.current;
        if (body === null || effectiveHeights.length < messages.length) return false;
        const contentTop = body.getBoundingClientRect().top - scrollerRect.top + node.scrollTop;
        const rowContentTop = contentTop + offsetForIndex(effectiveHeights, index);
        node.scrollTop = Math.max(0, rowContentTop - desiredTop);
        const actualScrollTop = node.scrollTop;
        const actualViewOffset = rowContentTop - actualScrollTop;
        store.setAnchor(revealAnchorSnapshot(request.rowId, actualViewOffset, true), true);
        store.setApplyingAnchor(actualScrollTop);
        syncVirtualWindowFromScroll(node);
        return true;
      }
      const row = node.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(request.rowId)}"]`);
      if (row === null) return false;
      const rowContentTop = row.getBoundingClientRect().top - scrollerRect.top + node.scrollTop;
      node.scrollTop = Math.max(0, rowContentTop - desiredTop);
      const actualScrollTop = node.scrollTop;
      const actualViewOffset = rowContentTop - actualScrollTop;
      store.setAnchor(revealAnchorSnapshot(request.rowId, actualViewOffset, false), true);
      store.setApplyingAnchor(actualScrollTop);
      return true;
    };

    const reveal = store.getRevealRequest();
    if (reveal !== null) {
      const index = messages.findIndex((message) => message.id === reveal.rowId);
      if (index < 0) {
        store.setRevealRequest(null);
      } else if (reveal.kind === 'earlier' || prepended > 0) {
        store.clearAnchorSettleFrame();
        if (applyReveal(reveal, index)) {
          store.setRevealRequest(null);
          if (applyPlan()) startSettle();
          else if (store.getAnchorSettleFrameId() === null) store.setAnchorSettleAttempts(0);
          return;
        }
        store.setRevealRequest(null);
      }
    }

    if (
      shouldSuppressAnchor({
        autoFollow: store.getAutoFollow(),
        jumping: store.isJumping(),
        pendingExpandHeight: false,
        pendingFocusMessageId: store.getPendingFocusMessageId() !== null,
        pendingTaskJump: store.getPendingTaskJump() !== null,
        virtualFocus: store.getVirtualFocus() !== null,
        suppressAnchor: store.isSuppressAnchor(),
        isVirtual,
        wasVirtual,
      })
    ) {
      store.setSuppressAnchor(false);
      store.setAnchor(null);
      store.setAnchorRestore(null);
      cancelAnchorSettle();
      return;
    }

    if (store.getAnchorSettleFrameId() !== null) {
      store.clearAnchorSettleFrame();
    }

    if (applyPlan()) {
      startSettle();
    } else if (store.getAnchorSettleFrameId() === null) {
      store.setAnchorSettleAttempts(0);
    }
  });

  return captureAnchor;
}

export interface VirtualTrackAnchorDeps {
  readonly store: TranscriptViewportStore;
  readonly isVirtual: boolean;
  readonly messages: readonly Message[];
  readonly scrollerRef: RefObject<HTMLDivElement | null>;
  readonly virtualBodyRef: RefObject<HTMLDivElement | null>;
}

export function useVirtualTrackAnchor({
  store,
  isVirtual,
  messages,
  scrollerRef,
  virtualBodyRef,
}: VirtualTrackAnchorDeps): void {
  // Thread identity changes while virtualized: prepended older pages shift
  // every index (keep the window floor/focus aligned; the scroll anchor hook
  // preserves the reading position); a different first message is a thread
  // switch (restart pinned to the tail). Crossing the threshold upward adopts
  // the current DOM scroll position as the anchor instead of jumping.
  useLayoutEffect(() => {
    const track = store.getVirtualTrack();
    const firstId = messages[0]?.id ?? null;
    const becameVirtual = isVirtual && !track.wasVirtual;
    if (becameVirtual && !store.getAutoFollow()) {
      const node = scrollerRef.current;
      const body = virtualBodyRef.current;
      if (node !== null && body !== null) {
        const relativeTop = node.getBoundingClientRect().top - body.getBoundingClientRect().top;
        store.updateVirtualScroll({
          scrollTop: Math.max(0, relativeTop),
          viewportHeight: node.clientHeight > 0 ? node.clientHeight : store.getVirtualViewportHeight(),
        });
      }
      store.setVirtualTrack({ firstId, wasVirtual: true });
      return;
    }
    if (!isVirtual) {
      store.setVirtualTrack({ firstId, wasVirtual: false });
      return;
    }
    if (track.firstId === null || track.firstId === firstId) {
      store.setVirtualTrack({ firstId, wasVirtual: true });
      return;
    }
    const prepended = messages.findIndex((message) => message.id === track.firstId);
    // Index shifts (window floor/focus) and viewport preservation are owned by
    // `useTranscriptScrollAnchor` in the same commit. Here only a thread switch
    // (old first row absent) resets to the tail.
    if (prepended <= 0) {
      store.setAutoFollow(true);
      store.setPendingFocusMessageId(null);
      store.setPendingTaskJump(null);
      store.updateVirtualFocus(null);
      store.updateVirtualStartFloor(null);
      store.updateVirtualScroll({
        scrollTop: 0,
        viewportHeight: store.getVirtualViewportHeight(),
      });
    }
    store.setVirtualTrack({ firstId, wasVirtual: true });
  }, [isVirtual, messages, scrollerRef, store, virtualBodyRef]);
}
