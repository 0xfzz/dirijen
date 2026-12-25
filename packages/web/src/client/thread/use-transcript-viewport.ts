/**
 * Imperative transcript viewport handle (scroll-to-bottom/message/task)
 * wired onto the scroller owned by TranscriptView. State reads/writes go
 * through the single viewport store; the legacy ref-shaped dependency overload
 * remains only for existing embedding tests.
 */
import type { Message } from '@dirijen/web-sdk';
import { type RefObject, useEffect } from 'react';
import { revealActivityGroupForTask } from './activity-group-reveal.ts';
import { scheduleFrame as defaultScheduleFrame } from './frame-port.ts';
import { type RunningBackgroundTask, runningBackgroundTasks } from './running-tasks.ts';
import type { TranscriptDomPort, TranscriptViewportHandle } from './transcript-view-types.ts';
import type {
  TranscriptViewportStore,
  VirtualFocus,
  VirtualScrollPosition,
} from './transcript-viewport-store.ts';
import type { VirtualWindow } from './virtual-transcript.ts';

interface RefLike<T> {
  current: T;
}

export type { TranscriptDomPort, TranscriptScrollTarget } from './transcript-view-types.ts';

export interface TaskScrollOptions {
  readonly dom?: TranscriptDomPort | null | undefined;
  readonly revealGroup?: ((taskId: string) => boolean) | undefined;
  readonly requestFrame?: ((callback: () => void) => void) | undefined;
  readonly scrollBehavior?: 'smooth' | 'auto' | undefined;
}

function escapeSelector(value: string): string {
  if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') return CSS.escape(value);
  return value.replace(/["\\]/g, '\\$&');
}

export function createDomTranscriptPort(scroller: HTMLElement | null): TranscriptDomPort | null {
  if (scroller === null) return null;
  return {
    findTask(taskId, messageId) {
      const taskSelector = `[data-block="task"][data-task-id="${escapeSelector(taskId)}"]`;
      const node =
        scroller.querySelector(taskSelector) ??
        scroller.querySelector(`[data-message-id="${escapeSelector(messageId)}"]`);
      return node instanceof HTMLElement ? node : null;
    },
    findMessage(messageId) {
      const node = scroller.querySelector(`[data-message-id="${escapeSelector(messageId)}"]`);
      return node instanceof HTMLElement ? node : null;
    },
  };
}

function defaultRequestFrame(callback: () => void): void {
  defaultScheduleFrame(callback);
}

export function scrollTranscriptToTask(
  scroller: HTMLElement | null,
  task: RunningBackgroundTask,
  options: TaskScrollOptions = {},
): void {
  const dom = options.dom !== undefined ? options.dom : createDomTranscriptPort(scroller);
  if (dom === null) return;
  const behavior = options.scrollBehavior ?? 'smooth';
  const reveal = (): void => {
    const node = dom.findTask(task.taskId, task.messageId) ?? dom.findMessage(task.messageId);
    node?.scrollIntoView({ behavior, block: 'center' });
  };
  const opened = (options.revealGroup ?? revealActivityGroupForTask)(task.taskId);
  if (opened) {
    (options.requestFrame ?? defaultRequestFrame)(reveal);
  } else {
    reveal();
  }
}

interface ViewportHandleSource {
  getIsVirtual(): boolean;
  getMessages(): readonly Message[];
  getVirtualWindow(): VirtualWindow | null;
  getVirtualViewportHeight(): number;
  getPendingTaskJump(): RunningBackgroundTask | null;
  setPendingTaskJump(value: RunningBackgroundTask | null): void;
  getPendingFocusMessageId(): string | null;
  setPendingFocusMessageId(value: string | null): void;
  unpinForScroll(): void;
  setAutoFollow(value: boolean): void;
  setPinned(value: boolean): void;
  updateVirtualFocus(next: VirtualFocus | null): void;
  updateVirtualScroll(next: VirtualScrollPosition): void;
  updateVirtualStartFloor(next: number | null): void;
}

export interface StoreTranscriptViewportDeps {
  readonly store: TranscriptViewportStore;
  readonly viewportRef: RefObject<TranscriptViewportHandle | null> | undefined;
  readonly scrollerRef: RefObject<HTMLDivElement | null>;
  readonly now?: (() => number) | undefined;
  readonly scheduleFrame?: ((callback: () => void) => void) | undefined;
  readonly domPort?: TranscriptDomPort | null | undefined;
}

export interface TranscriptViewportDeps {
  readonly viewportRef: RefObject<TranscriptViewportHandle | null> | undefined;
  readonly isVirtual: boolean;
  readonly messages: readonly Message[];
  readonly scrollerRef: RefLike<HTMLDivElement | null>;
  readonly autoFollowRef: RefLike<boolean>;
  readonly pinnedRef: RefLike<boolean>;
  readonly setPinned: (value: boolean) => void;
  readonly pendingTaskJumpRef: RefLike<RunningBackgroundTask | null>;
  readonly pendingFocusMessageIdRef: RefLike<string | null>;
  readonly virtualScrollRef: RefLike<{ scrollTop: number; viewportHeight: number }>;
  readonly virtualWindowRef: RefLike<VirtualWindow | null>;
  readonly updateVirtualFocus: (next: { index: number; nonce: number } | null) => void;
  readonly updateVirtualScroll: (next: { scrollTop: number; viewportHeight: number }) => void;
  readonly updateVirtualStartFloor: (next: number | null) => void;
  readonly now?: (() => number) | undefined;
  readonly scheduleFrame?: ((callback: () => void) => void) | undefined;
  readonly domPort?: TranscriptDomPort | null | undefined;
}

function legacySource(deps: TranscriptViewportDeps): ViewportHandleSource {
  return {
    getIsVirtual: () => deps.isVirtual,
    getMessages: () => deps.messages,
    getVirtualWindow: () => deps.virtualWindowRef.current,
    getVirtualViewportHeight: () => deps.virtualScrollRef.current.viewportHeight,
    getPendingTaskJump: () => deps.pendingTaskJumpRef.current,
    setPendingTaskJump: (value) => {
      deps.pendingTaskJumpRef.current = value;
    },
    getPendingFocusMessageId: () => deps.pendingFocusMessageIdRef.current,
    setPendingFocusMessageId: (value) => {
      deps.pendingFocusMessageIdRef.current = value;
    },
    unpinForScroll: () => {
      deps.autoFollowRef.current = false;
      if (deps.pinnedRef.current) {
        deps.pinnedRef.current = false;
        deps.setPinned(false);
      }
    },
    setAutoFollow: (value) => {
      deps.autoFollowRef.current = value;
    },
    setPinned: (value) => {
      deps.pinnedRef.current = value;
      deps.setPinned(value);
    },
    updateVirtualFocus: (next) => deps.updateVirtualFocus(next),
    updateVirtualScroll: (next) => deps.updateVirtualScroll(next),
    updateVirtualStartFloor: (next) => deps.updateVirtualStartFloor(next),
  };
}

function useViewportHandle({
  source,
  viewportRef,
  scrollerRef,
  now,
  scheduleFrame,
  domPort,
}: {
  readonly source: ViewportHandleSource;
  readonly viewportRef: RefObject<TranscriptViewportHandle | null> | undefined;
  readonly scrollerRef: RefObject<HTMLDivElement | null>;
  readonly now: () => number;
  readonly scheduleFrame: (callback: () => void) => void;
  readonly domPort: TranscriptDomPort | null | undefined;
}): void {
  useEffect(() => {
    if (viewportRef === undefined) return;
    const domForScroller = (): TranscriptDomPort | null =>
      domPort !== undefined ? domPort : createDomTranscriptPort(scrollerRef.current);
    const scrollToMessageId = (messageId: string): void => {
      const scroller = scrollerRef.current;
      if (scroller === null) return;
      const existing = domForScroller()?.findMessage(messageId) ?? null;
      if (existing !== null) {
        source.unpinForScroll();
        existing.scrollIntoView({ behavior: 'smooth', block: 'center' });
        return;
      }
      if (!source.getIsVirtual()) return;
      const index = source.getMessages().findIndex((message) => message.id === messageId);
      if (index < 0) return;
      // Expand/position the window on the target BEFORE the DOM query
      // (layout effect scrolls once mounted); never a silent no-op.
      source.unpinForScroll();
      source.setPendingTaskJump(null);
      source.setPendingFocusMessageId(messageId);
      source.updateVirtualFocus({ index, nonce: now() });
    };
    viewportRef.current = {
      scrollToBottom: () => {
        const node = scrollerRef.current;
        if (node === null) return;
        source.setAutoFollow(true);
        source.setPinned(true);
        source.setPendingTaskJump(null);
        source.setPendingFocusMessageId(null);
        source.updateVirtualFocus(null);
        source.updateVirtualStartFloor(null);
        if (source.getIsVirtual()) {
          // Mount the tail first (bottom anchor), then glide to it; scrolling
          // to the spacer-estimated height alone would land on blank space.
          source.updateVirtualScroll({
            scrollTop: Number.POSITIVE_INFINITY,
            viewportHeight: source.getVirtualViewportHeight(),
          });
          scheduleFrame(() => {
            const current = scrollerRef.current;
            if (current !== null) current.scrollTo({ top: current.scrollHeight, behavior: 'smooth' });
          });
          return;
        }
        node.scrollTo({ top: node.scrollHeight, behavior: 'smooth' });
      },
      scrollToMessage: scrollToMessageId,
      scrollToAttention: () => {
        const messages = source.getMessages();
        for (let index = messages.length - 1; index >= 0; index -= 1) {
          const message = messages[index];
          if (message?.blocks.some((block) => block.type === 'attention' && block.outcome === undefined)) {
            scrollToMessageId(message.id);
            return;
          }
        }
      },
      scrollToBackgroundTask: (taskId: string) => {
        const messages = source.getMessages();
        const task = runningBackgroundTasks(messages).find((candidate) => candidate.taskId === taskId);
        if (task === undefined) return;
        if (source.getIsVirtual()) {
          const index = messages.findIndex((message) => message.id === task.messageId);
          const win = source.getVirtualWindow();
          const mounted = index >= 0 && win !== null && index >= win.startIndex && index < win.endIndex;
          if (index >= 0 && !mounted) {
            source.unpinForScroll();
            source.setPendingFocusMessageId(null);
            source.setPendingTaskJump(task);
            source.updateVirtualFocus({ index, nonce: now() });
            return;
          }
        }
        source.unpinForScroll();
        scrollTranscriptToTask(scrollerRef.current, task, {
          ...(domPort !== undefined ? { dom: domPort } : {}),
          requestFrame: scheduleFrame,
        });
      },
    };
    return () => {
      viewportRef.current = null;
    };
  }, [domPort, now, scheduleFrame, scrollerRef, source, viewportRef]);
}

export function useTranscriptViewport(deps: StoreTranscriptViewportDeps): void;
/** Compatibility overload for legacy ref-shaped callers/tests. */
export function useTranscriptViewport(deps: TranscriptViewportDeps): void;
export function useTranscriptViewport(deps: StoreTranscriptViewportDeps | TranscriptViewportDeps): void {
  const source: ViewportHandleSource = 'store' in deps ? deps.store : legacySource(deps);
  const now = deps.now ?? Date.now;
  const scheduleFrame = deps.scheduleFrame ?? defaultRequestFrame;
  const domPort = deps.domPort;
  useViewportHandle({
    source,
    viewportRef: deps.viewportRef,
    scrollerRef: deps.scrollerRef,
    now,
    scheduleFrame,
    domPort,
  });
}
