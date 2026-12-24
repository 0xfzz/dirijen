/**
 * Imperative transcript viewport handle (scroll-to-bottom/message/task)
 * wired onto the scroller owned by TranscriptView.
 */
import type { Message } from '@dirijen/web-sdk';
import { useEffect, useMemo } from 'react';
import { type RunningBackgroundTask, runningBackgroundTasks } from './running-tasks.ts';
import type { TranscriptViewportHandle } from './transcript-view-types.ts';
import type { VirtualWindow } from './virtual-transcript.ts';

interface RefLike<T> {
  current: T;
}

export function scrollTranscriptToTask(scroller: HTMLElement | null, task: RunningBackgroundTask): void {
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
}

export interface TranscriptViewportDeps {
  readonly viewportRef: RefLike<TranscriptViewportHandle | null> | undefined;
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
}

export function useTranscriptViewport({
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
}: TranscriptViewportDeps): void {
  // Background tasks still marked running anywhere in the transcript: derived
  // from the same fold the rows render, so the strip (in SessionPane) can
  // never disagree with the blocks it points at.
  const runningTasks = useMemo(() => runningBackgroundTasks(messages), [messages]);

  useEffect(() => {
    if (viewportRef === undefined) return;
    viewportRef.current = {
      scrollToBottom: () => {
        const node = scrollerRef.current;
        if (node === null) return;
        autoFollowRef.current = true;
        pinnedRef.current = true;
        setPinned(true);
        pendingTaskJumpRef.current = null;
        pendingFocusMessageIdRef.current = null;
        updateVirtualFocus(null);
        updateVirtualStartFloor(null);
        if (isVirtual) {
          // Mount the tail first (bottom anchor), then glide to it; scrolling
          // to the spacer-estimated height alone would land on blank space.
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
        scrollTranscriptToTask(scrollerRef.current, task);
      },
    };
    return () => {
      viewportRef.current = null;
    };
  }, [
    autoFollowRef,
    isVirtual,
    messages,
    pendingFocusMessageIdRef,
    pendingTaskJumpRef,
    pinnedRef,
    runningTasks,
    scrollerRef,
    setPinned,
    updateVirtualFocus,
    updateVirtualScroll,
    updateVirtualStartFloor,
    viewportRef,
    virtualScrollRef,
    virtualWindowRef,
  ]);
}
