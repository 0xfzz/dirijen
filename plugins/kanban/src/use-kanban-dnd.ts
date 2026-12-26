/**
 * Pointer-event Kanban drag-and-drop controller.
 *
 * Replaces fragile native HTML5 drag-and-drop (broken on touch, flickering
 * `dragleave`, cancelled by mid-drag React updates, blind `dataTransfer`) with
 * unified mouse/touch/stylus pointer tracking, a 6px click-vs-drag threshold,
 * accurate midpoint insertion indicators for both cross-column moves and
 * same-column reordering, and edge auto-scrolling.
 */
import { type PointerEvent as ReactPointerEvent, useCallback, useEffect, useRef, useState } from 'react';
import type { KanbanTask } from './shared.ts';

const DRAG_THRESHOLD_PX = 6;
const AUTO_SCROLL_EDGE_PX = 56;
const AUTO_SCROLL_STEP_PX = 12;

export interface KanbanDropTarget {
  readonly columnId: string;
  readonly index: number;
}

export interface ActiveDragState {
  readonly task: KanbanTask;
  readonly x: number;
  readonly y: number;
  readonly offsetX: number;
  readonly offsetY: number;
  readonly width: number;
  readonly dropTarget: KanbanDropTarget | null;
}

interface PendingDrag {
  readonly pointerId: number;
  readonly task: KanbanTask;
  readonly startX: number;
  readonly startY: number;
  readonly offsetX: number;
  readonly offsetY: number;
  readonly width: number;
  active: boolean;
}

export interface UseKanbanDndOptions {
  readonly disabled: boolean;
  readonly scrollContainerRef: React.RefObject<HTMLDivElement | null>;
  readonly onDropTask: (taskId: string, columnId: string, index: number) => void;
}

function hitTestColumnAndIndex(
  clientX: number,
  clientY: number,
  draggedTaskId: string,
): KanbanDropTarget | null {
  const columns = Array.from(document.querySelectorAll<HTMLElement>('[data-kanban-col]'));
  if (columns.length === 0) return null;

  let matchedCol: HTMLElement | null = null;
  for (const col of columns) {
    const rect = col.getBoundingClientRect();
    if (clientX >= rect.left && clientX <= rect.right && clientY >= rect.top && clientY <= rect.bottom) {
      matchedCol = col;
      break;
    }
  }
  // Forgiving horizontal match if pointer drifts slightly above/below a column lane.
  if (matchedCol === null) {
    let bestDist = 48;
    for (const col of columns) {
      const rect = col.getBoundingClientRect();
      const clampedX = Math.max(rect.left, Math.min(clientX, rect.right));
      const clampedY = Math.max(rect.top, Math.min(clientY, rect.bottom));
      const dist = Math.hypot(clientX - clampedX, clientY - clampedY);
      if (dist < bestDist) {
        bestDist = dist;
        matchedCol = col;
      }
    }
  }
  if (matchedCol === null) return null;

  const columnId = matchedCol.dataset['kanbanCol'];
  if (!columnId) return null;

  const cardNodes = Array.from(matchedCol.querySelectorAll<HTMLElement>('[data-kanban-card]')).filter(
    (node) => node.dataset['kanbanCard'] !== draggedTaskId,
  );
  let index = cardNodes.length;
  for (let i = 0; i < cardNodes.length; i += 1) {
    const node = cardNodes[i];
    if (node === undefined) continue;
    const rect = node.getBoundingClientRect();
    const midY = rect.top + rect.height / 2;
    if (clientY < midY) {
      index = i;
      break;
    }
  }
  return { columnId, index };
}

function autoScrollBoard(container: HTMLElement | null, clientX: number, clientY: number): void {
  if (container === null) return;
  const rect = container.getBoundingClientRect();
  if (container.scrollWidth > container.clientWidth) {
    if (clientX < rect.left + AUTO_SCROLL_EDGE_PX) {
      container.scrollLeft -= AUTO_SCROLL_STEP_PX;
    } else if (clientX > rect.right - AUTO_SCROLL_EDGE_PX) {
      container.scrollLeft += AUTO_SCROLL_STEP_PX;
    }
  }
  if (container.scrollHeight > container.clientHeight) {
    if (clientY < rect.top + AUTO_SCROLL_EDGE_PX) {
      container.scrollTop -= AUTO_SCROLL_STEP_PX;
    } else if (clientY > rect.bottom - AUTO_SCROLL_EDGE_PX) {
      container.scrollTop += AUTO_SCROLL_STEP_PX;
    }
  }
}

export function useKanbanDnd({ disabled, scrollContainerRef, onDropTask }: UseKanbanDndOptions) {
  const [activeDrag, setActiveDrag] = useState<ActiveDragState | null>(null);
  const pendingRef = useRef<PendingDrag | null>(null);
  const activeRef = useRef<ActiveDragState | null>(null);
  const suppressClickRef = useRef(false);
  const onDropRef = useRef(onDropTask);
  onDropRef.current = onDropTask;

  const clearDrag = useCallback((): void => {
    pendingRef.current = null;
    activeRef.current = null;
    setActiveDrag(null);
    document.body.classList.remove('kanban-dragging-body');
  }, []);

  useEffect(() => {
    const handlePointerMove = (event: PointerEvent): void => {
      const pending = pendingRef.current;
      if (pending === null || event.pointerId !== pending.pointerId) return;

      const dx = event.clientX - pending.startX;
      const dy = event.clientY - pending.startY;
      if (!pending.active) {
        if (Math.hypot(dx, dy) < DRAG_THRESHOLD_PX) return;
        pending.active = true;
        suppressClickRef.current = true;
        document.body.classList.add('kanban-dragging-body');
      }

      event.preventDefault();
      autoScrollBoard(scrollContainerRef.current, event.clientX, event.clientY);
      const dropTarget = hitTestColumnAndIndex(event.clientX, event.clientY, pending.task.id);
      const next: ActiveDragState = {
        task: pending.task,
        x: event.clientX - pending.offsetX,
        y: event.clientY - pending.offsetY,
        offsetX: pending.offsetX,
        offsetY: pending.offsetY,
        width: pending.width,
        dropTarget,
      };
      activeRef.current = next;
      setActiveDrag(next);
    };

    const handlePointerUp = (event: PointerEvent): void => {
      const pending = pendingRef.current;
      if (pending === null || event.pointerId !== pending.pointerId) return;
      const current = activeRef.current;
      const wasDragging = pending.active;
      clearDrag();

      if (wasDragging) {
        // Keep click suppressed for the synthetic click right after pointerup.
        window.setTimeout(() => {
          suppressClickRef.current = false;
        }, 0);
        if (current?.dropTarget !== null && current?.dropTarget !== undefined) {
          onDropRef.current(current.task.id, current.dropTarget.columnId, current.dropTarget.index);
        }
      }
    };

    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && pendingRef.current !== null) {
        clearDrag();
        suppressClickRef.current = false;
      }
    };

    window.addEventListener('pointermove', handlePointerMove, { passive: false });
    window.addEventListener('pointerup', handlePointerUp);
    window.addEventListener('pointercancel', handlePointerUp);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', handlePointerUp);
      window.removeEventListener('pointercancel', handlePointerUp);
      window.removeEventListener('keydown', handleKeyDown);
      document.body.classList.remove('kanban-dragging-body');
    };
  }, [clearDrag, scrollContainerRef]);

  const startDrag = useCallback(
    (event: ReactPointerEvent<HTMLElement>, task: KanbanTask): void => {
      if (disabled) return;
      // Only start dragging from primary button (mouse) or touch/pen.
      if (event.pointerType === 'mouse' && event.button !== 0) return;
      const target = event.target as HTMLElement | null;
      if (target?.closest('[data-kanban-no-drag]') !== null) return;
      const rect = event.currentTarget.getBoundingClientRect();
      suppressClickRef.current = false;
      pendingRef.current = {
        pointerId: event.pointerId,
        task,
        startX: event.clientX,
        startY: event.clientY,
        offsetX: event.clientX - rect.left,
        offsetY: event.clientY - rect.top,
        width: rect.width,
        active: false,
      };
    },
    [disabled],
  );

  const shouldSuppressClick = useCallback((): boolean => suppressClickRef.current, []);

  return {
    activeDrag,
    draggingTaskId: activeDrag?.task.id ?? null,
    dropTarget: activeDrag?.dropTarget ?? null,
    startDrag,
    shouldSuppressClick,
  };
}
