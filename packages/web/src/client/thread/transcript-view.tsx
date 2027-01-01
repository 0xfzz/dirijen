// biome-ignore-all lint/a11y/noNoninteractiveTabindex: keyboard users need a focusable transcript scroll region

import type { Message } from '@dirijen/web-sdk';
import { Button, defineSurface } from '@dirijen/web-sdk/ui';
import { cn } from '@dirijen/web-sdk/ui/utils';
import { ArrowDown } from '@phosphor-icons/react';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import { mergeDelegationRows } from '../delegation/delegation-selectors.ts';
import { useDelegations } from '../delegation/use-delegations.ts';
import type { RunningBackgroundTask } from './running-tasks.ts';
import { useLiveMessageIds } from './transcript/live-messages.ts';
import {
  TranscriptBusyIndicator,
  TranscriptEarlierControls,
  TranscriptEmptyPlaceholder,
  TranscriptLoadingPlaceholder,
  TranscriptVirtualBody,
} from './transcript/view-parts.tsx';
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
  jumpSettleStep,
  layoutGrowthSnapDecision,
  layoutSettlingScrollDecision,
  shouldLoadOlderAtScroll,
  shouldShowEarlierAtScroll,
} from './transcript-scroll-policy.ts';

/**
 * Visually coalesce consecutive top-level assistant messages (no intervening
 * user/tool message) into one turn so reopened native history folds tool runs
 * into ActivityGroups instead of leaving blank row gaps between steps.
 */
function isMergeableAssistantMessage(prev: Message | undefined, msg: Message): boolean {
  return (
    prev !== undefined &&
    prev.role === 'assistant' &&
    prev.agentId === undefined &&
    msg.role === 'assistant' &&
    msg.agentId === undefined
  );
}

function mergeAssistantMessages(last: Message, msg: Message): Message {
  return {
    ...last,
    blocks: [...last.blocks, ...msg.blocks],
    ...(last.model === undefined && msg.model !== undefined ? { model: msg.model } : {}),
  };
}

function coalesceAssistantTurns(messages: readonly Message[]): readonly Message[] {
  if (messages.length < 2) return messages;
  let merged: Message[] | null = null;
  for (let i = 0; i < messages.length; i += 1) {
    const msg = messages[i];
    if (msg === undefined) continue;
    const prev = merged !== null ? merged.at(-1) : messages[i - 1];
    if (!isMergeableAssistantMessage(prev, msg)) {
      if (merged !== null) merged.push(msg);
      continue;
    }
    if (merged === null) merged = messages.slice(0, i);
    const last = merged.at(-1);
    if (last !== undefined) merged[merged.length - 1] = mergeAssistantMessages(last, msg);
  }
  return merged ?? messages;
}

import {
  distanceFromBottom,
  INITIAL_VISIBLE_MESSAGES,
  type TranscriptViewProps,
  VISIBLE_WINDOW_STEP,
} from './transcript-view-types.ts';
import type { TranscriptScrollBox, TranscriptScrollMetrics } from './transcript-viewport-store.ts';
import { useTranscriptViewportStore } from './use-transcript-viewport-store.ts';
import {
  usePendingVirtualFocus,
  useTranscriptScrollAnchor,
  useVirtualRowMeasurement,
  useVirtualTrackAnchor,
} from './use-transcript-virtual-effects.ts';
import { useVirtualTranscriptSync } from './use-transcript-virtual-sync.ts';

export type { TranscriptViewportHandle } from './transcript-view-types.ts';

import { useTranscriptLayoutFollow } from './use-transcript-layout-follow.ts';
import { useDetectUserScrollUp, useTranscriptScrollInput } from './use-transcript-scroll-input.ts';
import { scrollTranscriptToTask, useTranscriptViewport } from './use-transcript-viewport.ts';

function isSyntheticAnchorScroll(node: HTMLDivElement, expected: number | null): boolean {
  return expected !== null && Math.abs(node.scrollTop - expected) <= 1;
}

function applyJumpScrollIfNeeded(args: {
  readonly node: HTMLDivElement;
  readonly isVirtual: boolean;
  readonly distance: number;
  readonly store: ReturnType<typeof useTranscriptViewportStore>;
  readonly syncVirtualWindowFromScroll: (node: HTMLDivElement) => void;
  readonly snapToBottom: (stopMomentum?: boolean) => void;
}): boolean {
  if (args.isVirtual) args.syncVirtualWindowFromScroll(args.node);
  if (!args.store.isJumping()) return false;
  if (args.distance > 2) args.snapToBottom(true);
  return true;
}

function applyScrollFollowDecisions(args: {
  readonly store: ReturnType<typeof useTranscriptViewportStore>;
  readonly scrollTop: number;
  readonly clientHeight: number;
  readonly scrollHeight: number;
  readonly distance: number;
  readonly prev: TranscriptScrollMetrics;
  readonly prevBox: TranscriptScrollBox;
  readonly snapToBottom: (stopMomentum?: boolean) => void;
  readonly cancelLayoutSettle: () => void;
}): boolean {
  const { store, scrollTop, clientHeight, scrollHeight, distance, prev, prevBox } = args;
  const settling = layoutSettlingScrollDecision({
    layoutSettling: store.isLayoutSettling(),
    autoFollow: store.getAutoFollow(),
    scrollTop,
    prevScrollTop: prev.scrollTop,
    distance,
  });
  if (settling.handled) {
    if (settling.snap) args.snapToBottom();
    return true;
  }
  if (
    layoutGrowthSnapDecision({
      autoFollow: store.getAutoFollow(),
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
    args.snapToBottom();
    return true;
  }
  const follow = autoFollowOnScroll({
    autoFollow: store.getAutoFollow(),
    scrollTop,
    prevScrollTop: prev.scrollTop,
    distance,
  });
  store.setAutoFollow(follow.autoFollow);
  if (follow.cancelLayoutSettle) args.cancelLayoutSettle();
  return false;
}

const VIRTUAL_OLDER_WALL_TOLERANCE_PX = 100;

function applyScrollHistoryExpansion(args: {
  readonly hasOlder: boolean;
  readonly loadingOlder: boolean;
  readonly scrollTop: number;
  readonly isVirtual: boolean;
  readonly hiddenCount: number;
  readonly autoFollow: boolean;
  readonly handleLoadOlder: () => void;
  readonly showEarlierAtScroll: () => void;
}): void {
  // Auto-paging on scroll is a reader gesture, never an initial layout snap:
  // short transcripts can sit at the top while still pinned to the bottom.
  const canAutoLoadOlder =
    !args.autoFollow &&
    (args.isVirtual
      ? args.scrollTop <= VIRTUAL_OLDER_WALL_TOLERANCE_PX
      : shouldLoadOlderAtScroll({
          hasOlder: args.hasOlder,
          loadingOlder: args.loadingOlder,
          scrollTop: args.scrollTop,
          isVirtual: args.isVirtual,
          hiddenCount: args.hiddenCount,
        }));
  if (canAutoLoadOlder) {
    args.handleLoadOlder();
  }
  if (
    shouldShowEarlierAtScroll({
      isVirtual: args.isVirtual,
      scrollTop: args.scrollTop,
      hiddenCount: args.hiddenCount,
    })
  ) {
    args.showEarlierAtScroll();
  }
}

export const TranscriptView = defineSurface('transcript.view', TranscriptViewView);

function TranscriptViewView({
  messages: rawMessages,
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
  viewportPorts,
  error = null,
}: TranscriptViewProps & { readonly error?: string | null | undefined }) {
  const { delegations } = useDelegations();
  const messages = useMemo(
    () => mergeDelegationRows(coalesceAssistantTurns(rawMessages), delegations, session?.id, hasOlder),
    [rawMessages, delegations, session?.id, hasOlder],
  );
  const liveMessageIds = useLiveMessageIds(session?.id, loading, messages);
  // Only DOM handles live in refs; all viewport/scroll geometry state is owned
  // by the single TranscriptViewportStore below.
  const scrollerRef = useRef<HTMLDivElement>(null);
  const innerRef = useRef<HTMLDivElement>(null);
  const virtualBodyRef = useRef<HTMLDivElement>(null);
  const store = useTranscriptViewportStore({
    messages,
    sessionId: session?.id ?? null,
    initialVisibleCount,
  });
  const snapshot = store.getSnapshot();
  const { isVirtual, effectiveHeights, virtualWindow, pinned, hiddenCount } = snapshot;
  const syncVirtualWindowFromScroll = useVirtualTranscriptSync({ store, virtualBodyRef });

  const jumpToTask = useCallback(
    (task: RunningBackgroundTask): void => {
      scrollTranscriptToTask(scrollerRef.current, task, {
        ...(viewportPorts?.domPort !== undefined ? { dom: viewportPorts.domPort } : {}),
        ...(viewportPorts?.scheduleFrame !== undefined ? { requestFrame: viewportPorts.scheduleFrame } : {}),
      });
    },
    [viewportPorts?.domPort, viewportPorts?.scheduleFrame],
  );

  useTranscriptViewport({
    store,
    viewportRef,
    scrollerRef,
    ...(viewportPorts?.now !== undefined ? { now: viewportPorts.now } : {}),
    ...(viewportPorts?.scheduleFrame !== undefined ? { scheduleFrame: viewportPorts.scheduleFrame } : {}),
    ...(viewportPorts?.domPort !== undefined ? { domPort: viewportPorts.domPort } : {}),
  });

  const visibleMessages = useMemo(
    () => (hiddenCount > 0 ? messages.slice(hiddenCount) : messages),
    [hiddenCount, messages],
  );

  // Scroll-triggered local expansion keeps the reader's row pinned in place
  // (the anti-jump invariant); explicit button clicks reveal the new rows above.
  const showEarlierAtScroll = useCallback((): void => {
    store.cancelAnchorSettle();
    store.captureAnchor(true);
    store.setVisibleLimit((prev) => prev + VISIBLE_WINDOW_STEP);
  }, [store]);

  const snapToBottom = useCallback(
    (stopMomentum = false): void => {
      const node = scrollerRef.current;
      if (node === null) return;
      if (stopMomentum && typeof node.scrollTo === 'function') {
        // `instant` aborts active WebKit touch momentum / smooth scrolls instead of gliding back up.
        node.scrollTo({ top: node.scrollHeight, behavior: 'instant' });
      }
      node.scrollTop = node.scrollHeight;
      store.setMetrics(node.scrollTop, node.clientHeight, node.scrollHeight);
    },
    [store],
  );

  const cancelJump = useCallback((): void => {
    store.setJumping(false);
    store.clearJumpFrame();
  }, [store]);

  const cancelLayoutSettle = useCallback((): void => {
    store.setLayoutSettling(false);
    store.clearLayoutFrame();
  }, [store]);

  const cancelUserScroll = useCallback((): void => {
    cancelJump();
    cancelLayoutSettle();
  }, [cancelJump, cancelLayoutSettle]);

  // Explicit "Show earlier messages" (non-virtual compact window): reveal the
  // newly expanded local rows instead of preserving the old offset.
  const showEarlier = useCallback((): void => {
    if (isVirtual) return;
    store.cancelAnchorSettle();
    cancelJump();
    cancelLayoutSettle();
    store.setAutoFollow(false);
    store.setPinned(false);
    const hidden = store.getHiddenCount();
    const boundaryId = hidden > 0 ? messages[hidden]?.id : undefined;
    if (boundaryId !== undefined) {
      store.setRevealRequest({ kind: 'earlier', rowId: boundaryId });
    }
    store.setVisibleLimit((prev) => prev + VISIBLE_WINDOW_STEP);
  }, [cancelJump, cancelLayoutSettle, isVirtual, messages, store]);

  const detectUserScrollUp = useDetectUserScrollUp({
    store,
    scrollerRef,
    cancelUserScroll,
  });

  // Automatic top-edge/wheel paging keeps the reading row anchored (no jump
  // while the reader is at the wall).
  const handleLoadOlder = useCallback((): void => {
    store.cancelAnchorSettle();
    store.captureAnchor(true);
    onLoadOlder?.();
  }, [onLoadOlder, store]);

  // Explicit button click requests older history and visibly reveals the new
  // page when it arrives (the layout effect consumes the reveal request).
  const handleLoadOlderClick = useCallback((): void => {
    if (onLoadOlder === undefined || hasOlder !== true || loadingOlder) return;
    store.cancelAnchorSettle();
    cancelJump();
    cancelLayoutSettle();
    store.setAutoFollow(false);
    store.setPinned(false);
    const boundaryId = messages[0]?.id;
    if (boundaryId !== undefined) {
      store.setRevealRequest({ kind: 'older', rowId: boundaryId });
    }
    onLoadOlder();
  }, [cancelJump, cancelLayoutSettle, hasOlder, loadingOlder, messages, onLoadOlder, store]);

  // A failed/empty older-page request must not leave a reveal armed for a
  // future unrelated prepend.
  useEffect(() => {
    if (!loadingOlder && store.getRevealRequest()?.kind === 'older') {
      store.setRevealRequest(null);
    }
  }, [loadingOlder, store]);

  const scheduleLayoutSnap = useCallback((): void => {
    store.setLayoutSettling(true);
    if (store.getLayoutFrameId() !== null) return;
    if (typeof requestAnimationFrame === 'function') {
      const frame = requestAnimationFrame(() => {
        store.setLayoutFrameId(null);
        if (detectUserScrollUp()) return;
        if (store.getAutoFollow()) snapToBottom();
        store.setLayoutSettling(false);
      });
      store.setLayoutFrameId(frame);
    } else {
      if (detectUserScrollUp()) {
        store.setLayoutSettling(false);
        return;
      }
      snapToBottom();
      store.setLayoutSettling(false);
    }
  }, [detectUserScrollUp, snapToBottom, store]);

  const jumpToLatest = useCallback((): void => {
    cancelJump();
    store.setAutoFollow(true);
    store.setPinned(true);
    store.setPendingFocusMessageId(null);
    store.setPendingTaskJump(null);
    store.updateVirtualFocus(null);
    store.updateVirtualStartFloor(null);
    store.updateVirtualScroll({
      scrollTop: Number.POSITIVE_INFINITY,
      viewportHeight: store.getVirtualViewportHeight(),
    });
    const node = scrollerRef.current;
    if (node === null) return;

    store.setJumping(true);
    snapToBottom(true);

    // Re-apply across frames until mobile inertia and layout clamping settle at the bottom.
    let settledFrames = 0;
    let attempts = 0;
    const settle = (): void => {
      store.setJumpFrameId(null);
      if (!store.isJumping()) return;
      const current = scrollerRef.current;
      if (current === null) {
        store.setJumping(false);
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
        store.setJumping(false);
        return;
      }
      store.setJumpFrameId(requestAnimationFrame(settle));
    };

    if (typeof requestAnimationFrame === 'function') {
      store.setJumpFrameId(requestAnimationFrame(settle));
    } else {
      store.setJumping(false);
    }
  }, [cancelJump, detectUserScrollUp, snapToBottom, store]);

  const cancelAnchorSettle = useCallback((): void => {
    store.cancelAnchorSettle();
  }, [store]);

  const captureBeforeDisclosure = useCallback((): void => {
    store.cancelAnchorSettle();
    store.captureAnchor(true);
  }, [store]);

  useTranscriptScrollInput({
    store,
    scrollerRef,
    cancelJump,
    cancelUserScroll,
    cancelAnchorSettle,
    hasOlder,
    loadingOlder,
    onLoadOlderAtTop: handleLoadOlder,
  });

  const onScroll = useCallback((): void => {
    const node = scrollerRef.current;
    if (node === null) return;
    const { scrollTop, clientHeight, scrollHeight } = node;
    const distance = scrollHeight - scrollTop - clientHeight;
    const { previous: prev, previousBox: prevBox } = store.recordScrollMetrics(
      scrollTop,
      clientHeight,
      scrollHeight,
    );

    // Ignore only the synthetic scroll event from our own anchor correction;
    // any other scrollTop is a real scroll and releases the anchor lock.
    if (isSyntheticAnchorScroll(node, store.getApplyingAnchor())) return;
    store.cancelAnchorSettle();

    // Virtual window follows the scroll position (also during programmatic
    // jumps); done before the pin logic below flips auto-follow, so the
    // numeric anchor is already correct when rendering switches off bottom.
    if (
      applyJumpScrollIfNeeded({
        node,
        isVirtual,
        distance,
        store,
        syncVirtualWindowFromScroll,
        snapToBottom,
      })
    ) {
      return;
    }

    if (
      applyScrollFollowDecisions({
        store,
        scrollTop,
        clientHeight,
        scrollHeight,
        distance,
        prev,
        prevBox,
        snapToBottom,
        cancelLayoutSettle,
      })
    ) {
      return;
    }

    store.updatePinnedForDistance(distance);
    store.captureAnchor();

    // Near the top, page in the next older harness-history page automatically
    // (the same way local hidden messages expand below). Do it after local
    // window expansion has fully revealed its rows so the two prepends never
    // race each other in one scroll event.
    applyScrollHistoryExpansion({
      hasOlder,
      loadingOlder,
      scrollTop: node.scrollTop,
      isVirtual,
      hiddenCount,
      autoFollow: store.getAutoFollow(),
      handleLoadOlder,
      showEarlierAtScroll,
    });
  }, [
    cancelLayoutSettle,
    handleLoadOlder,
    hasOlder,
    hiddenCount,
    isVirtual,
    loadingOlder,
    showEarlierAtScroll,
    snapToBottom,
    store,
    syncVirtualWindowFromScroll,
  ]);

  // Stay pinned to the bottom across streaming growth; anchored readers are
  // restored by the unified scroll-anchor controller below.
  useLayoutEffect(() => {
    void visibleMessages;
    void virtualWindow;
    if (detectUserScrollUp()) return;
    if (store.getAutoFollow()) snapToBottom();
  }, [detectUserScrollUp, snapToBottom, store, visibleMessages, virtualWindow]);

  useTranscriptScrollAnchor({
    store,
    isVirtual,
    messages,
    effectiveHeights,
    scrollerRef,
    virtualBodyRef,
    syncVirtualWindowFromScroll,
  });

  useTranscriptLayoutFollow({
    loading,
    innerRef,
    scrollerRef,
    store,
    detectUserScrollUp,
    scheduleLayoutSnap,
    syncVirtualWindowFromScroll,
    snapToBottom,
  });

  // Measure mounted virtual rows into the height cache (ResizeObserver), so
  // spacer geometry uses real heights once a row has been seen — including
  // the streaming tail growing and activity groups expanding/collapsing.
  useVirtualRowMeasurement({
    store,
    isVirtual,
    messages,
    virtualWindow,
    virtualBodyRef,
  });
  // exactly, then hand the anchor back to plain scroll position.
  usePendingVirtualFocus({
    store,
    isVirtual,
    virtualWindow,
    messages,
    scrollerRef,
    jumpToTask,
  });
  useVirtualTrackAnchor({
    store,
    isVirtual,
    messages,
    scrollerRef,
    virtualBodyRef,
  });

  return (
    <div className="relative min-h-0 flex-1">
      <section
        ref={scrollerRef}
        onScroll={onScroll}
        onPointerDownCapture={captureBeforeDisclosure}
        onClickCapture={captureBeforeDisclosure}
        onKeyDownCapture={(event) => {
          if (event.key === 'Enter' || event.key === ' ') captureBeforeDisclosure();
        }}
        data-slot="transcript"
        aria-label="Conversation transcript"
        tabIndex={0}
        className="h-full overflow-x-hidden overflow-y-auto overscroll-contain outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/30"
        style={{ overflowAnchor: 'none' }}
      >
        <div
          ref={innerRef}
          className={cn(
            'mx-auto w-full max-w-(--chat-content-max-width) px-4 pt-6 pb-16 max-compact:px-4 max-compact:pt-4',
            messages.length === 0 && !loading ? 'flex min-h-full flex-col' : isVirtual ? '' : 'space-y-6',
          )}
        >
          <TranscriptEarlierControls
            visible={messages.length > 0}
            isVirtual={isVirtual}
            hiddenCount={hiddenCount}
            showEarlier={showEarlier}
            hasOlder={hasOlder}
            onLoadOlder={onLoadOlder === undefined ? undefined : handleLoadOlderClick}
            loadingOlder={loadingOlder}
          />
          {loading && messages.length === 0 ? <TranscriptLoadingPlaceholder loading={loading} /> : null}
          {!loading && messages.length === 0 && error === null ? (
            <TranscriptEmptyPlaceholder
              busy={busy}
              session={session}
              emptyBranchLabel={emptyBranchLabel}
              emptyDirtyCount={emptyDirtyCount}
              onSelectStarter={onSelectStarter}
            />
          ) : null}
          {messages.length > 0 && isVirtual && virtualWindow !== null ? (
            <TranscriptVirtualBody
              virtualBodyRef={virtualBodyRef}
              messages={messages}
              virtualWindow={virtualWindow}
              resolveAttachmentUrl={resolveAttachmentUrl}
              busy={busy}
              liveMessageIds={liveMessageIds}
            />
          ) : null}
          {messages.length > 0 && (!isVirtual || virtualWindow === null)
            ? visibleMessages.map((message, offset) => {
                const isLatest = offset === visibleMessages.length - 1;
                const isLive =
                  message.role === 'user'
                    ? liveMessageIds.has(message.id)
                    : liveMessageIds.has(message.id) || (busy && isLatest);
                return (
                  <MessageRow
                    key={message.id}
                    message={message}
                    resolveAttachmentUrl={resolveAttachmentUrl}
                    live={isLive}
                    streaming={busy && isLatest}
                    autoOpenFailed={isLatest}
                  />
                );
              })
            : null}
          {busy ? <TranscriptBusyIndicator /> : null}
        </div>
      </section>
      {/* The only floating overlay: a transient scroll affordance, small enough
          to sit over the transcript tail without covering content. Persistent
          notices (running background tasks included) live in flow in
          SessionPane, above the composer — never pinned over the text. */}
      {pinned ? null : (
        <div className="pointer-events-none absolute inset-x-0 bottom-2.5 z-(--z-sticky) flex justify-center px-3">
          <Button
            type="button"
            size="sm"
            variant="default"
            shape="pill"
            onMouseDown={(event) => {
              // Keep composer focus intact so tapping Jump to latest doesn't trigger keyboard-dismiss churn.
              event.preventDefault();
            }}
            onPointerDown={(event) => {
              event.preventDefault();
            }}
            onClick={jumpToLatest}
            className="pointer-events-auto h-7 gap-1.5 px-3 text-ui-xs font-normal shadow-elev-1 touch-manipulation touch-or-compact:h-auto touch-or-compact:min-h-10"
          >
            <ArrowDown size={13} aria-hidden="true" />
            <span>Jump to latest</span>
          </Button>
        </div>
      )}
    </div>
  );
}
