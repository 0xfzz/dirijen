import type { Message, Session } from '@dirijen/web-sdk';
import { Button, Overridable, Skeleton, Slot } from '@dirijen/web-sdk/ui';
import { ArrowDown, CircleNotch } from '@phosphor-icons/react';
import { type RefObject, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { type RunningBackgroundTask, runningBackgroundTasks } from './running-tasks.ts';
import { ThreadEmptyCanvas } from './thread-empty-canvas.tsx';
import { MessageRow } from './transcript-message-row.tsx';

/**
 * What a caller outside the transcript may ask of it.
 *
 * The pane used to reach back in with `paneRef.current.querySelector(...)` against
 * selectors the transcript never rendered, so both methods were silent no-ops.
 * A ref to this handle is the contract instead.
 */
export interface TranscriptViewportHandle {
  scrollToBottom(): void;
  scrollToMessage(messageId: string): void;
  /** Scroll a background task block into view, opening its folded activity group first. */
  scrollToBackgroundTask(taskId: string): void;
}

interface TranscriptViewProps {
  messages: readonly Message[];
  /** Receives the imperative viewport handle, so nothing has to guess a selector. */
  viewportRef?: RefObject<TranscriptViewportHandle | null> | undefined;
  loading: boolean;
  busy?: boolean;
  hasOlder?: boolean | undefined;
  loadingOlder?: boolean | undefined;
  initialVisibleCount?: number | undefined;
  onLoadOlder?: (() => void) | undefined;
  resolveAttachmentUrl?: ((url: string) => string) | undefined;
  /** Session context for the blank-thread canvas; omitted in standalone renders. */
  session?: Session | undefined;
  /** Live git branch for the blank-thread canvas context row. */
  emptyBranchLabel?: string | null | undefined;
  /** Uncommitted change count; ranks the diff starter first when dirty. */
  emptyDirtyCount?: number | undefined;
  /** Dispatches a starter prompt into the session composer. */
  onSelectStarter?: ((prompt: string) => void) | undefined;
}

/** Distance from the bottom, in px, within which auto-follow stays locked to the bottom edge. */
const AUTO_FOLLOW_THRESHOLD = 8;
/** Distance from the bottom, in px, before showing the Jump to latest pill (exceeds pb-16 = 64px). */
const PIN_THRESHOLD = 72;
const INITIAL_VISIBLE_MESSAGES = 60;
const VISIBLE_WINDOW_STEP = 60;

function distanceFromBottom(node: HTMLElement): number {
  return node.scrollHeight - node.scrollTop - node.clientHeight;
}

/**
 * The scrolling thread.
 *
 * Stays pinned to the bottom while the user is there, and offers a jump-to-latest
 * button the moment they scroll up — so streaming text never yanks the view away
 * from something they are reading.
 */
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
  const touchStartYRef = useRef<number | null>(null);
  const pinnedRef = useRef(true);
  const [pinned, setPinned] = useState(true);
  const metricsRef = useRef({ scrollTop: 0, clientHeight: 0, scrollHeight: 0 });
  const scrollBoxRef = useRef({ clientHeight: 0, scrollHeight: 0 });
  const jumpingRef = useRef(false);
  const jumpRafRef = useRef<number | null>(null);
  const layoutSettlingRef = useRef(false);
  const layoutRafRef = useRef<number | null>(null);
  const [visibleLimit, setVisibleLimit] = useState(initialVisibleCount);
  const prevFirstMsgIdRef = useRef<string | null>(null);
  const pendingExpandHeightRef = useRef<number | null>(null);

  const firstMsgId = messages[0]?.id ?? null;
  if (firstMsgId !== prevFirstMsgIdRef.current) {
    prevFirstMsgIdRef.current = firstMsgId;
    pendingExpandHeightRef.current = null;
    if (visibleLimit !== initialVisibleCount) {
      setVisibleLimit(initialVisibleCount);
    }
  }

  // Background tasks still marked running anywhere in the transcript: derived
  // from the same fold the rows render, so the strip (in SessionPane) can
  // never disagree with the blocks it points at.
  const runningTasks = useMemo(() => runningBackgroundTasks(messages), [messages]);

  const jumpToTask = useCallback((task: RunningBackgroundTask): void => {
    const scroller = scrollerRef.current;
    if (scroller === null) return;
    const taskSelector = `[data-block="task"][data-task-id="${CSS.escape(task.taskId)}"]`;
    const reveal = (): void => {
      const node =
        scroller.querySelector(taskSelector) ??
        scroller.querySelector(`[data-message-id="${CSS.escape(task.messageId)}"]`);
      if (node instanceof HTMLElement) node.scrollIntoView({ behavior: 'smooth', block: 'center' });
    };
    // The block may sit inside a folded activity group: open the group
    // first (its header trigger is the group's first button), then scroll
    // once the expansion has laid out.
    const group = scroller.querySelector(taskSelector)?.closest('[data-block="activity_group"]');
    if (group instanceof HTMLElement && group.dataset.state === 'closed') {
      group.querySelector('button')?.click();
      requestAnimationFrame(reveal);
    } else {
      reveal();
    }
  }, []);

  useEffect(() => {
    if (viewportRef === undefined) return;
    viewportRef.current = {
      scrollToBottom: () => {
        const node = scrollerRef.current;
        if (node !== null) node.scrollTo({ top: node.scrollHeight, behavior: 'smooth' });
      },
      scrollToMessage: (messageId: string) => {
        const node = scrollerRef.current?.querySelector(`[data-message-id="${CSS.escape(messageId)}"]`);
        if (node instanceof HTMLElement) node.scrollIntoView({ behavior: 'smooth', block: 'center' });
      },
      scrollToBackgroundTask: (taskId: string) => {
        const task = runningTasks.find((candidate) => candidate.taskId === taskId);
        if (task !== undefined) jumpToTask(task);
      },
    };
    return () => {
      viewportRef.current = null;
    };
  }, [jumpToTask, runningTasks, viewportRef]);

  const hiddenCount = Math.max(0, messages.length - visibleLimit);
  const visibleMessages = useMemo(
    () => (hiddenCount > 0 ? messages.slice(hiddenCount) : messages),
    [hiddenCount, messages],
  );

  const showEarlier = useCallback((): void => {
    const node = scrollerRef.current;
    if (node !== null && pendingExpandHeightRef.current === null) {
      pendingExpandHeightRef.current = node.scrollHeight;
    }
    setVisibleLimit((prev) => prev + VISIBLE_WINDOW_STEP);
  }, []);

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

  const handleWheel = useCallback(
    (event: WheelEvent): void => {
      cancelUserScroll();
      if (event.deltaY < -1) {
        autoFollowRef.current = false;
      }
    },
    [cancelUserScroll],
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
      if (touch !== undefined && startY !== null && touch.clientY - startY > 4) {
        autoFollowRef.current = false;
      }
    },
    [cancelUserScroll],
  );

  const scheduleLayoutSnap = useCallback((): void => {
    layoutSettlingRef.current = true;
    if (layoutRafRef.current !== null) return;
    if (typeof requestAnimationFrame === 'function') {
      layoutRafRef.current = requestAnimationFrame(() => {
        layoutRafRef.current = null;
        if (autoFollowRef.current) snapToBottom();
        layoutSettlingRef.current = false;
      });
    } else {
      snapToBottom();
      layoutSettlingRef.current = false;
    }
  }, [snapToBottom]);

  const jumpToLatest = useCallback((): void => {
    cancelJump();
    autoFollowRef.current = true;
    pinnedRef.current = true;
    setPinned(true);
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
      attempts += 1;
      if (distanceFromBottom(current) > 2) {
        settledFrames = 0;
        snapToBottom(true);
      } else {
        settledFrames += 1;
      }
      if (settledFrames >= 2 || attempts >= 12) {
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
  }, [cancelJump, snapToBottom]);

  const onScroll = useCallback((): void => {
    const node = scrollerRef.current;
    if (node === null) return;
    const prev = metricsRef.current;
    const prevBox = scrollBoxRef.current;
    const { scrollTop, clientHeight, scrollHeight } = node;
    const distance = scrollHeight - scrollTop - clientHeight;
    metricsRef.current = { scrollTop, clientHeight, scrollHeight };
    scrollBoxRef.current = { clientHeight, scrollHeight };

    if (jumpingRef.current) {
      if (distance > 2) snapToBottom(true);
      return;
    }

    if (layoutSettlingRef.current && autoFollowRef.current && scrollTop >= prev.scrollTop - 0.5) {
      if (distance > 2) snapToBottom();
      return;
    }

    // Only keep auto-follow locked across layout/viewport resizes when already following the bottom edge.
    // Never snap back down if the user scrolled slightly up or stopped in the bottom padding below Copy.
    const boxShrankOrGrew = clientHeight < prevBox.clientHeight || scrollHeight > prevBox.scrollHeight;
    if (
      autoFollowRef.current &&
      distance > AUTO_FOLLOW_THRESHOLD &&
      scrollTop >= prev.scrollTop - 0.5 &&
      (clientHeight < prev.clientHeight || scrollHeight > prev.scrollHeight || boxShrankOrGrew)
    ) {
      snapToBottom();
      return;
    }

    if (scrollTop < prev.scrollTop - 0.5 && distance > AUTO_FOLLOW_THRESHOLD) {
      autoFollowRef.current = false;
    } else if (distance <= AUTO_FOLLOW_THRESHOLD) {
      autoFollowRef.current = true;
    } else if (!autoFollowRef.current && distance > AUTO_FOLLOW_THRESHOLD) {
      autoFollowRef.current = false;
    }

    const next = distance <= PIN_THRESHOLD;
    if (pinnedRef.current !== next) {
      pinnedRef.current = next;
      setPinned(next);
    }

    if (scrollTop < 140 && hiddenCount > 0) {
      showEarlier();
    }
  }, [hiddenCount, showEarlier, snapToBottom]);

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
    if (autoFollowRef.current) snapToBottom();
  }, [snapToBottom, visibleMessages]);

  // Keep pinned when async blocks, pane switches, or viewport/keyboard resizes change transcript height.
  useEffect(() => {
    const inner = innerRef.current;
    const scroller = scrollerRef.current;
    if ((inner === null && scroller === null) || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      const node = scrollerRef.current;
      if (node === null) return;
      if (autoFollowRef.current) {
        scheduleLayoutSnap();
        return;
      }
      const dist = distanceFromBottom(node);
      const nextPinned = dist <= PIN_THRESHOLD;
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
  }, [scheduleLayoutSnap]);

  // The first paint of a loaded thread should start at the bottom.
  useEffect(() => {
    if (!loading && autoFollowRef.current) {
      snapToBottom();
      const node = scrollerRef.current;
      if (node !== null) {
        scrollBoxRef.current = { clientHeight: node.clientHeight, scrollHeight: node.scrollHeight };
      }
    }
  }, [loading, snapToBottom]);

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
  }, [cancelJump, cancelUserScroll, handleTouchMove, handleTouchStart, handleWheel]);

  return (
    <div className="relative min-h-0 flex-1">
      <div
        ref={scrollerRef}
        onScroll={onScroll}
        data-slot="transcript"
        className="h-full overflow-y-auto overscroll-contain"
      >
        <div
          ref={innerRef}
          className={`mx-auto w-full max-w-[var(--chat-content-max-width)] px-4 pt-6 pb-16 max-compact:px-3 ${
            messages.length === 0 && !loading ? 'flex min-h-full flex-col' : 'space-y-6'
          }`}
        >
          {hiddenCount > 0 ? (
            <div className="flex justify-center">
              <Button type="button" variant="outline" size="sm" onClick={showEarlier}>
                {`Show earlier messages (${hiddenCount} older)`}
              </Button>
            </div>
          ) : null}
          {hasOlder ? (
            <div className="flex justify-center">
              <Button type="button" variant="outline" size="sm" onClick={onLoadOlder} disabled={loadingOlder}>
                {loadingOlder ? 'Loading earlier messages…' : 'Load earlier messages'}
              </Button>
            </div>
          ) : null}
          <Slot id="transcript.above" context={{ messages, busy }} />
          {loading && messages.length === 0 ? (
            <Overridable
              id="transcript.loading"
              props={{ loading }}
              fallback={() => (
                <div className="space-y-4 py-8">
                  <div className="flex justify-end">
                    <Skeleton className="h-10 w-56 rounded-2xl" />
                  </div>
                  <div className="space-y-2">
                    <Skeleton className="h-4 w-3/4" />
                    <Skeleton className="h-4 w-2/3" />
                    <Skeleton className="h-4 w-1/2" />
                  </div>
                  <div className="text-center text-ui-xs text-muted-foreground">Loading conversation…</div>
                </div>
              )}
            />
          ) : messages.length === 0 ? (
            <Overridable
              id="transcript.empty"
              props={{ busy, session, branchLabel: emptyBranchLabel, dirtyCount: emptyDirtyCount }}
              fallback={() => (
                <div className="my-auto pb-[6vh] touch-or-compact:my-0 touch-or-compact:mt-auto touch-or-compact:pb-2">
                  <ThreadEmptyCanvas
                    session={session}
                    branchLabel={emptyBranchLabel}
                    dirtyCount={emptyDirtyCount}
                    busy={busy}
                    onSelectStarter={onSelectStarter}
                  />
                </div>
              )}
            />
          ) : (
            visibleMessages.map((message) => (
              <MessageRow key={message.id} message={message} resolveAttachmentUrl={resolveAttachmentUrl} />
            ))
          )}
          <Slot id="transcript.below" context={{ messages, busy }} />
          {busy ? (
            <div className="flex items-center gap-2 text-ui-xs text-muted-foreground">
              <CircleNotch size={13} className="shrink-0 animate-spin text-info" aria-hidden="true" />
              <span>Working…</span>
            </div>
          ) : null}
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
