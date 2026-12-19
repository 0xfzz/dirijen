// biome-ignore-all lint/a11y/noNoninteractiveTabindex: transcript scroller is keyboard focusable
// biome-ignore-all lint/a11y/useSemanticElements: transcript scroller uses an explicit region role
import type { Message, Session } from '@dirijen/web-sdk';
import { Button, Overridable, Skeleton } from '@dirijen/web-sdk/ui';
import { ArrowDown, CircleNotch } from '@phosphor-icons/react';
import { type RefObject, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { type RunningBackgroundTask, runningBackgroundTasks } from './running-tasks.ts';
import { ThreadEmptyCanvas } from './thread-empty-canvas.tsx';
import { MessageRow } from './transcript-message-row.tsx';
import {
  createVirtualTranscriptAdapter,
  createWindowComputer,
  estimateMessageHeight,
  offsetForIndex,
  ROW_GAP_PX,
  VIRTUAL_TRANSCRIPT_OVERSCAN,
  VIRTUAL_TRANSCRIPT_THRESHOLD,
  type VirtualTranscriptAdapter,
  type VirtualWindow,
  type WindowComputer,
} from './virtual-transcript.ts';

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
/**
 * Safety valve (roadmap 1.4.1): true bidirectional windowing only engages
 * beyond this many messages (50, so both the 100-message remote session-open
 * scenario and the 250-message benchmark are windowed — rendering 100 rich
 * rows unvirtualized costs ~500 ms under 4× CPU slowdown). Lists at/below it
 * keep the `visibleLimit` behaviour above
 * verbatim; above it the virtual branches below (bottom-pinning,
 * scroll-to-message, show-earlier, older-page prepend compensation) are
 * size-independent and already battle-tested on longer lists.
 */
const VIRTUALIZE_MESSAGE_THRESHOLD = VIRTUAL_TRANSCRIPT_THRESHOLD;
const FALLBACK_VIEWPORT_HEIGHT_PX = 600;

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

  const updateVirtualScroll = useCallback((next: { scrollTop: number; viewportHeight: number }): void => {
    virtualScrollRef.current = next;
    setVirtualScroll(next);
  }, []);
  const updateVirtualStartFloor = useCallback((next: number | null): void => {
    virtualStartFloorRef.current = next;
    setVirtualStartFloor(next);
  }, []);
  const updateVirtualFocus = useCallback((next: { index: number; nonce: number } | null): void => {
    virtualFocusRef.current = next;
    setVirtualFocus(next);
  }, []);

  /**
   * Recompute the mounted slice from the live scroll position (relative to
   * the virtual body, whose rect accounts for the buttons/slots above it).
   * The ref mirror updates on every scroll event; state only changes when
   * the window itself changes, so steady scrolling does not re-render.
   * Approaching the mounted window's top expands the start floor upward
   * ("show earlier" while scrolling), bounded by clearing the floor once
   * the scroll window has moved well past it.
   */
  const syncVirtualWindowFromScroll = useCallback((node: HTMLElement): void => {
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
  }, []);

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
    if (group instanceof HTMLElement && group.dataset['state'] === 'closed') {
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
        if (node === null) return;
        if (isVirtual) {
          // Mount the tail first (bottom anchor), then glide to it; scrolling
          // to the spacer-estimated height alone would land on blank space.
          autoFollowRef.current = true;
          pinnedRef.current = true;
          setPinned(true);
          updateVirtualFocus(null);
          updateVirtualStartFloor(null);
          updateVirtualScroll({
            scrollTop: Number.POSITIVE_INFINITY,
            viewportHeight: virtualScrollRef.current.viewportHeight,
          });
          requestAnimationFrame(() => {
            const current = scrollerRef.current;
            if (current !== null) current.scrollTo({ top: current.scrollHeight, behavior: 'smooth' });
          });
          return;
        }
        node.scrollTo({ top: node.scrollHeight, behavior: 'smooth' });
      },
      scrollToMessage: (messageId: string) => {
        const scroller = scrollerRef.current;
        if (scroller === null) return;
        const existing = scroller.querySelector(`[data-message-id="${CSS.escape(messageId)}"]`);
        if (existing instanceof HTMLElement) {
          existing.scrollIntoView({ behavior: 'smooth', block: 'center' });
          return;
        }
        if (!isVirtual) return;
        const index = messages.findIndex((message) => message.id === messageId);
        if (index < 0) return;
        // Expand/position the window on the target BEFORE the DOM query
        // (layout effect scrolls once mounted); never a silent no-op.
        autoFollowRef.current = false;
        pinnedRef.current = false;
        setPinned(false);
        pendingTaskJumpRef.current = null;
        pendingFocusMessageIdRef.current = messageId;
        updateVirtualFocus({ index, nonce: Date.now() });
      },
      scrollToBackgroundTask: (taskId: string) => {
        const task = runningTasks.find((candidate) => candidate.taskId === taskId);
        if (task === undefined) return;
        if (isVirtual) {
          const index = messages.findIndex((message) => message.id === task.messageId);
          const win = virtualWindowRef.current;
          const mounted = index >= 0 && win !== null && index >= win.startIndex && index < win.endIndex;
          if (index >= 0 && !mounted) {
            autoFollowRef.current = false;
            pinnedRef.current = false;
            setPinned(false);
            pendingFocusMessageIdRef.current = null;
            pendingTaskJumpRef.current = task;
            updateVirtualFocus({ index, nonce: Date.now() });
            return;
          }
        }
        jumpToTask(task);
      },
    };
    return () => {
      viewportRef.current = null;
    };
  }, [
    isVirtual,
    jumpToTask,
    messages,
    runningTasks,
    updateVirtualFocus,
    updateVirtualScroll,
    updateVirtualStartFloor,
    viewportRef,
  ]);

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
  }, [cancelJump, snapToBottom, updateVirtualFocus, updateVirtualScroll, updateVirtualStartFloor]);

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

    // Virtual lists keep real scrollTop (spacers preserve geometry), so the
    // near-top expansion lives in the virtual sync above, not here.
    if (!isVirtualRef.current && scrollTop < 140 && hiddenCount > 0) {
      showEarlier();
    }
  }, [hiddenCount, showEarlier, snapToBottom, syncVirtualWindowFromScroll]);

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
    if (autoFollowRef.current) snapToBottom();
  }, [snapToBottom, visibleMessages, virtualWindow]);

  // Keep pinned when async blocks, pane switches, or viewport/keyboard resizes change transcript height.
  useEffect(() => {
    const inner = innerRef.current;
    const scroller = scrollerRef.current;
    if ((inner === null && scroller === null) || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      const node = scrollerRef.current;
      if (node === null) return;
      if (isVirtualRef.current) syncVirtualWindowFromScroll(node);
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
  }, [scheduleLayoutSnap, syncVirtualWindowFromScroll]);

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
  }, [isVirtual, virtualRenderedKey]);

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
  }, [isVirtual, jumpToTask, messages, updateVirtualFocus, updateVirtualScroll, virtualWindow]);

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
  }, [isVirtual, messages, updateVirtualFocus, updateVirtualScroll, updateVirtualStartFloor]);

  return (
    <div className="relative min-h-0 flex-1">
      <div
        ref={scrollerRef}
        onScroll={onScroll}
        data-slot="transcript"
        role="region"
        tabIndex={0}
        aria-label="Conversation transcript"
        className="h-full overflow-y-auto overscroll-contain outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/30"
      >
        <div
          ref={innerRef}
          className={`mx-auto w-full max-w-[var(--chat-content-max-width)] px-4 pt-6 pb-16 max-compact:px-3 ${
            messages.length === 0 && !loading ? 'flex min-h-full flex-col' : isVirtual ? '' : 'space-y-6'
          }`}
        >
          {(isVirtual ? virtualHiddenAbove > 0 : hiddenCount > 0) ? (
            <div className="flex justify-center">
              <Button type="button" variant="outline" size="sm" onClick={showEarlier}>
                {`Show earlier messages (${isVirtual ? virtualHiddenAbove : hiddenCount} older)`}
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
          ) : isVirtual && virtualWindow !== null ? (
            // Virtual body: spacers carry the unmounted rows' estimated /
            // measured heights; each mounted row wrapper carries the fixed
            // gap (ROW_GAP_PX margin) the spacer math assumes. Rows keep
            // memo + content-visibility inside MessageRow itself.
            <div ref={virtualBodyRef}>
              {virtualWindow.topSpacerPx > 0 ? (
                <div
                  aria-hidden="true"
                  data-virtual-spacer="top"
                  style={{ height: virtualWindow.topSpacerPx }}
                />
              ) : null}
              {messages.slice(virtualWindow.startIndex, virtualWindow.endIndex).map((message) => (
                <div key={message.id} data-virtual-row-id={message.id} style={{ marginBottom: ROW_GAP_PX }}>
                  <MessageRow message={message} resolveAttachmentUrl={resolveAttachmentUrl} />
                </div>
              ))}
              {virtualWindow.bottomSpacerPx > 0 ? (
                <div
                  aria-hidden="true"
                  data-virtual-spacer="bottom"
                  style={{ height: virtualWindow.bottomSpacerPx }}
                />
              ) : null}
            </div>
          ) : (
            visibleMessages.map((message) => (
              <MessageRow key={message.id} message={message} resolveAttachmentUrl={resolveAttachmentUrl} />
            ))
          )}
          {busy ? (
            <div role="status" className="flex items-center gap-2 text-ui-xs text-muted-foreground">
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
