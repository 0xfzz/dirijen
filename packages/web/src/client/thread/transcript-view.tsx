// biome-ignore-all lint/a11y/noNoninteractiveTabindex: transcript scroller is keyboard focusable
// biome-ignore-all lint/a11y/useSemanticElements: transcript scroller uses an explicit region role
import { Button } from '@dirijen/web-sdk/ui';
import { ArrowDown } from '@phosphor-icons/react';
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { RunningBackgroundTask } from './running-tasks.ts';
import { MessageRow } from './transcript-message-row.tsx';
/**
 * What a caller outside the transcript may ask of it.
 *
 * The pane used to reach back in with `paneRef.current.querySelector(...)` against
 * selectors the transcript never rendered, so both methods were silent no-ops.
 * A ref to this handle is the contract instead.
 */
import {
  autoFollowOnScroll,
  clearsRevealOlderAtTop,
  jumpSettleStep,
  layoutGrowthSnapDecision,
  layoutSettlingScrollDecision,
  marksRevealOlderAtTop,
  pinnedForDistance,
  shouldLoadOlderAtScroll,
  shouldShowEarlierAtScroll,
} from './transcript-scroll-policy.ts';
import {
  TranscriptBusyIndicator,
  TranscriptEarlierControls,
  TranscriptEmptyPlaceholder,
  TranscriptLoadingPlaceholder,
  TranscriptVirtualBody,
} from './transcript-view-parts.tsx';
import {
  distanceFromBottom,
  FALLBACK_VIEWPORT_HEIGHT_PX,
  INITIAL_VISIBLE_MESSAGES,
  type TranscriptViewProps,
  VIRTUALIZE_MESSAGE_THRESHOLD,
  VISIBLE_WINDOW_STEP,
} from './transcript-view-types.ts';
import {
  usePendingVirtualFocus,
  useTranscriptScrollAnchor,
  useVirtualRowMeasurement,
  useVirtualTrackAnchor,
} from './use-transcript-virtual-effects.ts';
import {
  createVirtualTranscriptAdapter,
  createWindowComputer,
  estimateMessageHeight,
  offsetForIndex,
  ROW_GAP_PX,
  VIRTUAL_TRANSCRIPT_OVERSCAN,
  type VirtualTranscriptAdapter,
  type VirtualWindow,
  type WindowComputer,
} from './virtual-transcript.ts';

export type { TranscriptViewportHandle } from './transcript-view-types.ts';

import { useTranscriptLayoutFollow } from './use-transcript-layout-follow.ts';
import { useDetectUserScrollUp, useTranscriptScrollInput } from './use-transcript-scroll-input.ts';
import { scrollTranscriptToTask, useTranscriptViewport } from './use-transcript-viewport.ts';
import { useVirtualTranscriptSync } from './use-transcript-virtual-sync.ts';

export function TranscriptView({
  messages,
  loading,
  busy = false,
  hasOlder = false,
  loadingOlder = false,
  initialVisibleCount = INITIAL_VISIBLE_MESSAGES,
  onLoadOlder,
  resolveAttachmentUrl,
  viewportRef,
  session,
  emptyBranchLabel,
  emptyDirtyCount = 0,
  onSelectStarter,
}: TranscriptViewProps) {
  const scrollerRef = useRef<HTMLDivElement>(null);
  const innerRef = useRef<HTMLDivElement>(null);
  const autoFollowRef = useRef(true);
  const pinnedRef = useRef(true);
  const [pinned, setPinned] = useState(true);
  const metricsRef = useRef({ scrollTop: 0, clientHeight: 0, scrollHeight: 0 });
  const scrollBoxRef = useRef({ clientHeight: 0, scrollHeight: 0 });
  const jumpingRef = useRef(false);
  const jumpRafRef = useRef<number | null>(null);
  const suppressAnchorRef = useRef(false);
  const revealOlderAtTopRef = useRef(false);
  const captureAnchorRef = useRef<() => void>(() => {});
  const layoutSettlingRef = useRef(false);
  const layoutRafRef = useRef<number | null>(null);
  const [visibleLimit, setVisibleLimit] = useState(initialVisibleCount);
  const prevSessionIdRef = useRef<string | null>(session?.id ?? null);
  const prevFirstMsgIdRef = useRef<string | null>(null);
  const pendingExpandHeightRef = useRef<number | null>(null);

  // --- Bidirectional windowing state (engaged only above the threshold) ---
  const isVirtual = messages.length > VIRTUALIZE_MESSAGE_THRESHOLD;
  const isVirtualRef = useRef(false);
  isVirtualRef.current = isVirtual;
  const measuredHeightsRef = useRef(new Map<string, number>());
  const virtualAdapterRef = useRef<VirtualTranscriptAdapter | null>(null);
  if (virtualAdapterRef.current === null) {
    virtualAdapterRef.current = createVirtualTranscriptAdapter(measuredHeightsRef.current);
  }
  // Reused prefix offsets for window math: the effective-heights array below
  // is rebuilt (`useMemo`) whenever messages/measurements change and is
  // never mutated in place, so its identity is a sound cache key — scroll
  // events within one render cycle reuse offsets instead of rebuilding an
  // O(n) array per event (see `createWindowComputer`).
  const windowComputerRef = useRef<WindowComputer | null>(null);
  if (windowComputerRef.current === null) {
    windowComputerRef.current = createWindowComputer();
  }
  const windowComputer = windowComputerRef.current;
  const virtualBodyRef = useRef<HTMLDivElement>(null);
  const [virtualScroll, setVirtualScroll] = useState({
    scrollTop: 0,
    viewportHeight: FALLBACK_VIEWPORT_HEIGHT_PX,
  });
  const virtualScrollRef = useRef({ scrollTop: 0, viewportHeight: FALLBACK_VIEWPORT_HEIGHT_PX });
  const [virtualFocus, setVirtualFocus] = useState<{ index: number; nonce: number } | null>(null);
  const virtualFocusRef = useRef<{ index: number; nonce: number } | null>(null);
  const [virtualStartFloor, setVirtualStartFloor] = useState<number | null>(null);
  const virtualStartFloorRef = useRef<number | null>(null);
  const [measuredVersion, setMeasuredVersion] = useState(0);
  const effectiveHeightsRef = useRef<readonly number[]>([]);
  const virtualWindowRef = useRef<VirtualWindow | null>(null);
  const pendingFocusMessageIdRef = useRef<string | null>(null);
  const pendingTaskJumpRef = useRef<RunningBackgroundTask | null>(null);
  const prevVirtualTrackRef = useRef<{ firstId: string | null; wasVirtual: boolean }>({
    firstId: null,
    wasVirtual: false,
  });

  const { updateVirtualScroll, updateVirtualStartFloor, updateVirtualFocus, syncVirtualWindowFromScroll } =
    useVirtualTranscriptSync({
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
    });

  const currentSessionId = session?.id ?? null;
  const firstMsgId = messages[0]?.id ?? null;
  if (currentSessionId !== prevSessionIdRef.current) {
    prevSessionIdRef.current = currentSessionId;
    prevFirstMsgIdRef.current = firstMsgId;
    pendingExpandHeightRef.current = null;
    if (visibleLimit !== initialVisibleCount) {
      setVisibleLimit(initialVisibleCount);
    }
  } else if (firstMsgId !== prevFirstMsgIdRef.current) {
    const prevFirstId = prevFirstMsgIdRef.current;
    prevFirstMsgIdRef.current = firstMsgId;
    const prependedCount = prevFirstId !== null ? messages.findIndex((m) => m.id === prevFirstId) : -1;
    if (prependedCount > 0) {
      // Older messages were prepended: expand visibleLimit so they stay visible.
      setVisibleLimit((prev) => prev + prependedCount);
    } else {
      pendingExpandHeightRef.current = null;
      if (visibleLimit !== initialVisibleCount) {
        setVisibleLimit(initialVisibleCount);
      }
    }
  }

  const jumpToTask = useCallback((task: RunningBackgroundTask): void => {
    scrollTranscriptToTask(scrollerRef.current, task);
  }, []);

  useTranscriptViewport({
    viewportRef,
    isVirtual,
    messages,
    scrollerRef,
    autoFollowRef,
    pinnedRef,
    setPinned,
    pendingTaskJumpRef,
    pendingFocusMessageIdRef,
    virtualScrollRef,
    virtualWindowRef,
    updateVirtualFocus,
    updateVirtualScroll,
    updateVirtualStartFloor,
  });

  const hiddenCount = Math.max(0, messages.length - visibleLimit);
  const visibleMessages = useMemo(
    () => (hiddenCount > 0 ? messages.slice(hiddenCount) : messages),
    [hiddenCount, messages],
  );

  // Effective (gap-included) heights while virtualized: measured cache first,
  // blocks-based estimate for never-mounted rows. Rebuilt when measurements
  // land (`measuredVersion`) or the message list changes.
  const effectiveHeights = useMemo(() => {
    void measuredVersion; // measurement-arrival trigger: the cache is a ref
    if (!isVirtual) return [];
    const adapter = virtualAdapterRef.current;
    if (adapter === null) return messages.map((message) => estimateMessageHeight(message) + ROW_GAP_PX);
    return messages.map((message) => adapter.heightFor(message));
  }, [isVirtual, measuredVersion, messages]);
  effectiveHeightsRef.current = effectiveHeights;

  const virtualWindow = useMemo((): VirtualWindow | null => {
    void virtualScroll; // scroll-arrival trigger: the anchor itself lives in a ref
    if (!isVirtual) return null;
    const focusIndex = virtualFocus?.index;
    const scrollTop =
      focusIndex !== undefined
        ? offsetForIndex(effectiveHeights, focusIndex)
        : autoFollowRef.current
          ? Number.POSITIVE_INFINITY
          : virtualScrollRef.current.scrollTop;
    return windowComputer.compute({
      count: messages.length,
      heights: effectiveHeights,
      scrollTop,
      viewportHeight: virtualScrollRef.current.viewportHeight,
      overscan: VIRTUAL_TRANSCRIPT_OVERSCAN,
      ...(focusIndex !== undefined ? { focusIndex } : {}),
      ...(virtualStartFloor !== null ? { startFloor: virtualStartFloor } : {}),
    });
  }, [
    effectiveHeights,
    isVirtual,
    messages.length,
    virtualFocus,
    virtualScroll,
    virtualStartFloor,
    windowComputer,
  ]);
  if (virtualWindow !== null) virtualWindowRef.current = virtualWindow;
  const virtualHiddenAbove = virtualWindow?.startIndex ?? 0;

  const showEarlier = useCallback((): void => {
    const node = scrollerRef.current;
    if (node !== null && pendingExpandHeightRef.current === null) {
      pendingExpandHeightRef.current = node.scrollHeight;
    }
    if (isVirtualRef.current) {
      // Convert spacer height into mounted rows above the window; absolute
      // scrollTop is unchanged, so the viewport anchor stays put (the
      // pending-expand layout effect absorbs estimate-vs-measured delta).
      const win = virtualWindowRef.current;
      if (win !== null && win.startIndex > 0) {
        updateVirtualStartFloor(Math.max(0, win.startIndex - VISIBLE_WINDOW_STEP));
        updateVirtualScroll({ ...virtualScrollRef.current });
      }
      return;
    }
    setVisibleLimit((prev) => prev + VISIBLE_WINDOW_STEP);
  }, [updateVirtualScroll, updateVirtualStartFloor]);

  const snapToBottom = useCallback((stopMomentum = false): void => {
    const node = scrollerRef.current;
    if (node === null) return;
    if (stopMomentum && typeof node.scrollTo === 'function') {
      // `instant` aborts active WebKit touch momentum / smooth scrolls instead of gliding back up.
      node.scrollTo({ top: node.scrollHeight, behavior: 'instant' });
    }
    node.scrollTop = node.scrollHeight;
    metricsRef.current = {
      scrollTop: node.scrollTop,
      clientHeight: node.clientHeight,
      scrollHeight: node.scrollHeight,
    };
  }, []);

  const cancelJump = useCallback((): void => {
    jumpingRef.current = false;
    if (jumpRafRef.current !== null) {
      cancelAnimationFrame(jumpRafRef.current);
      jumpRafRef.current = null;
    }
  }, []);

  const cancelLayoutSettle = useCallback((): void => {
    layoutSettlingRef.current = false;
    if (layoutRafRef.current !== null) {
      cancelAnimationFrame(layoutRafRef.current);
      layoutRafRef.current = null;
    }
  }, []);

  const cancelUserScroll = useCallback((): void => {
    cancelJump();
    cancelLayoutSettle();
  }, [cancelJump, cancelLayoutSettle]);

  const detectUserScrollUp = useDetectUserScrollUp({
    scrollerRef,
    autoFollowRef,
    pinnedRef,
    setPinned,
    metricsRef,
    cancelUserScroll,
  });

  const handleLoadOlder = useCallback((): void => {
    const node = scrollerRef.current;
    if (node !== null && marksRevealOlderAtTop(node.scrollTop)) revealOlderAtTopRef.current = true;
    onLoadOlder?.();
  }, [onLoadOlder]);

  const scheduleLayoutSnap = useCallback((): void => {
    layoutSettlingRef.current = true;
    if (layoutRafRef.current !== null) return;
    if (typeof requestAnimationFrame === 'function') {
      layoutRafRef.current = requestAnimationFrame(() => {
        layoutRafRef.current = null;
        if (detectUserScrollUp()) return;
        if (autoFollowRef.current) snapToBottom();
        layoutSettlingRef.current = false;
      });
    } else {
      if (detectUserScrollUp()) {
        layoutSettlingRef.current = false;
        return;
      }
      snapToBottom();
      layoutSettlingRef.current = false;
    }
  }, [detectUserScrollUp, snapToBottom]);

  const jumpToLatest = useCallback((): void => {
    cancelJump();
    autoFollowRef.current = true;
    pinnedRef.current = true;
    setPinned(true);
    pendingFocusMessageIdRef.current = null;
    pendingTaskJumpRef.current = null;
    updateVirtualFocus(null);
    updateVirtualStartFloor(null);
    updateVirtualScroll({
      scrollTop: Number.POSITIVE_INFINITY,
      viewportHeight: virtualScrollRef.current.viewportHeight,
    });
    const node = scrollerRef.current;
    if (node === null) return;

    jumpingRef.current = true;
    snapToBottom(true);

    // Re-apply across frames until mobile inertia and layout clamping settle at the bottom.
    let settledFrames = 0;
    let attempts = 0;
    const settle = (): void => {
      jumpRafRef.current = null;
      if (!jumpingRef.current) return;
      const current = scrollerRef.current;
      if (current === null) {
        jumpingRef.current = false;
        return;
      }
      if (detectUserScrollUp()) return;
      const step = jumpSettleStep({
        distance: distanceFromBottom(current),
        settledFrames,
        attempts,
      });
      attempts = step.attempts;
      settledFrames = step.settledFrames;
      if (step.snap) snapToBottom(true);
      if (step.done) {
        jumpingRef.current = false;
        return;
      }
      jumpRafRef.current = requestAnimationFrame(settle);
    };

    if (typeof requestAnimationFrame === 'function') {
      jumpRafRef.current = requestAnimationFrame(settle);
    } else {
      jumpingRef.current = false;
    }
  }, [
    cancelJump,
    detectUserScrollUp,
    snapToBottom,
    updateVirtualFocus,
    updateVirtualScroll,
    updateVirtualStartFloor,
  ]);

  useTranscriptScrollInput({
    scrollerRef,
    autoFollowRef,
    revealOlderAtTopRef,
    cancelJump,
    cancelUserScroll,
    hasOlder,
    loadingOlder,
    onLoadOlderAtTop: handleLoadOlder,
  });

  const onScroll = useCallback((): void => {
    const node = scrollerRef.current;
    if (node === null) return;
    const prev = metricsRef.current;
    const prevBox = scrollBoxRef.current;
    const { scrollTop, clientHeight, scrollHeight } = node;
    const distance = scrollHeight - scrollTop - clientHeight;
    metricsRef.current = { scrollTop, clientHeight, scrollHeight };
    scrollBoxRef.current = { clientHeight, scrollHeight };

    // Virtual window follows the scroll position (also during programmatic
    // jumps); done before the pin logic below flips `autoFollowRef`, so the
    // numeric anchor is already correct when rendering switches off bottom.
    if (isVirtualRef.current) syncVirtualWindowFromScroll(node);

    if (jumpingRef.current) {
      if (distance > 2) snapToBottom(true);
      return;
    }

    const settling = layoutSettlingScrollDecision({
      layoutSettling: layoutSettlingRef.current,
      autoFollow: autoFollowRef.current,
      scrollTop,
      prevScrollTop: prev.scrollTop,
      distance,
    });
    if (settling.handled) {
      if (settling.snap) snapToBottom();
      return;
    }

    // Only keep auto-follow locked across layout/viewport resizes when already following the bottom edge.
    // Never snap back down if the user scrolled slightly up or stopped in the bottom padding below Copy.
    if (
      layoutGrowthSnapDecision({
        autoFollow: autoFollowRef.current,
        scrollTop,
        prevScrollTop: prev.scrollTop,
        distance,
        clientHeight,
        prevClientHeight: prev.clientHeight,
        scrollHeight,
        prevScrollHeight: prev.scrollHeight,
        prevBoxClientHeight: prevBox.clientHeight,
        prevBoxScrollHeight: prevBox.scrollHeight,
      })
    ) {
      snapToBottom();
      return;
    }

    // Any real upward movement unpins, even the first few pixels inside the
    // auto-follow threshold band. Re-enabling auto-follow there made slow
    // trackpad/scrollbar upward motion get yanked back by the next stream chunk.
    const follow = autoFollowOnScroll({
      autoFollow: autoFollowRef.current,
      scrollTop,
      prevScrollTop: prev.scrollTop,
      distance,
    });
    autoFollowRef.current = follow.autoFollow;
    if (follow.cancelLayoutSettle) cancelLayoutSettle();

    const next = pinnedForDistance(distance);
    if (pinnedRef.current !== next) {
      pinnedRef.current = next;
      setPinned(next);
    }

    if (clearsRevealOlderAtTop(scrollTop)) revealOlderAtTopRef.current = false;
    captureAnchorRef.current();

    // Near the top, page in the next older harness-history page automatically
    // (the same way local hidden messages expand below). Do it after local
    // window expansion has fully revealed its rows so the two prepends never
    // race each other in one scroll event.
    if (
      shouldLoadOlderAtScroll({
        hasOlder,
        loadingOlder,
        scrollTop: node.scrollTop,
        isVirtual: isVirtualRef.current,
        hiddenCount,
      })
    ) {
      handleLoadOlder();
    }

    // Virtual lists keep real scrollTop (spacers preserve geometry), so the
    // near-top expansion lives in the virtual sync above, not here.
    if (
      shouldShowEarlierAtScroll({
        isVirtual: isVirtualRef.current,
        scrollTop,
        hiddenCount,
      })
    ) {
      showEarlier();
    }
  }, [
    cancelLayoutSettle,
    handleLoadOlder,
    hasOlder,
    hiddenCount,
    loadingOlder,
    showEarlier,
    snapToBottom,
    syncVirtualWindowFromScroll,
  ]);

  // Preserve viewport position when prepending earlier windowed messages; otherwise stay pinned.
  useLayoutEffect(() => {
    const expandBefore = pendingExpandHeightRef.current;
    if (expandBefore !== null) {
      pendingExpandHeightRef.current = null;
      const node = scrollerRef.current;
      if (node !== null) {
        const delta = node.scrollHeight - expandBefore;
        if (delta > 0) node.scrollTop += delta;
        metricsRef.current = {
          scrollTop: node.scrollTop,
          clientHeight: node.clientHeight,
          scrollHeight: node.scrollHeight,
        };
      }
      return;
    }
    void visibleMessages;
    void virtualWindow;
    if (detectUserScrollUp()) return;
    if (autoFollowRef.current) snapToBottom();
  }, [detectUserScrollUp, snapToBottom, visibleMessages, virtualWindow]);

  const captureAnchor = useTranscriptScrollAnchor({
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
  });
  captureAnchorRef.current = captureAnchor;

  useTranscriptLayoutFollow({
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
  });

  // Measure mounted virtual rows into the height cache (ResizeObserver), so
  // spacer geometry uses real heights once a row has been seen — including
  // the streaming tail growing and activity groups expanding/collapsing.
  useVirtualRowMeasurement({
    isVirtual,
    messages,
    virtualWindow,
    virtualBodyRef,
    virtualAdapterRef,
    setMeasuredVersion,
  });
  // exactly, then hand the anchor back to plain scroll position.
  usePendingVirtualFocus({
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
  });
  useVirtualTrackAnchor({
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
  });
  return (
    <div className="relative min-h-0 flex-1">
      <div
        ref={scrollerRef}
        onScroll={onScroll}
        data-slot="transcript"
        role="region"
        aria-label="Conversation transcript"
        className="h-full overflow-y-auto overscroll-contain outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/30"
        style={{ overflowAnchor: 'none' }}
      >
        <div
          ref={innerRef}
          className={`mx-auto w-full max-w-(--chat-content-max-width) px-4 pt-6 pb-16 max-compact:px-3 ${
            messages.length === 0 && !loading ? 'flex min-h-full flex-col' : isVirtual ? '' : 'space-y-6'
          }`}
        >
          <TranscriptEarlierControls
            isVirtual={isVirtual}
            virtualHiddenAbove={virtualHiddenAbove}
            hiddenCount={hiddenCount}
            showEarlier={showEarlier}
            hasOlder={hasOlder}
            onLoadOlder={onLoadOlder === undefined ? undefined : handleLoadOlder}
            loadingOlder={loadingOlder}
          />
          {loading && messages.length === 0 ? (
            <TranscriptLoadingPlaceholder loading={loading} />
          ) : messages.length === 0 ? (
            <TranscriptEmptyPlaceholder
              busy={busy}
              session={session}
              emptyBranchLabel={emptyBranchLabel}
              emptyDirtyCount={emptyDirtyCount}
              onSelectStarter={onSelectStarter}
            />
          ) : isVirtual && virtualWindow !== null ? (
            <TranscriptVirtualBody
              virtualBodyRef={virtualBodyRef}
              messages={messages}
              virtualWindow={virtualWindow}
              resolveAttachmentUrl={resolveAttachmentUrl}
            />
          ) : (
            visibleMessages.map((message) => (
              <MessageRow key={message.id} message={message} resolveAttachmentUrl={resolveAttachmentUrl} />
            ))
          )}
          {busy ? <TranscriptBusyIndicator /> : null}
        </div>
      </div>
      {/* The only floating overlay: a transient scroll affordance, small enough
          to sit over the transcript tail without covering content. Persistent
          notices (running background tasks included) live in flow in
          SessionPane, above the composer — never pinned over the text. */}
      {pinned ? null : (
        <div className="pointer-events-none absolute inset-x-0 bottom-2.5 z-(--z-sticky) flex justify-center px-3">
          <Button
            type="button"
            size="sm"
            variant="outline"
            shape="pill"
            onMouseDown={(event) => {
              // Keep composer focus intact so tapping Jump to latest doesn't trigger keyboard-dismiss churn.
              event.preventDefault();
            }}
            onPointerDown={(event) => {
              event.preventDefault();
            }}
            onClick={jumpToLatest}
            className="pointer-events-auto h-8 gap-1.5 bg-background/95 px-3 text-ui-xs shadow-elev-2 backdrop-blur-xs touch-manipulation"
          >
            <ArrowDown size={13} aria-hidden="true" />
            <span>Jump to latest</span>
          </Button>
        </div>
      )}
    </div>
  );
}
