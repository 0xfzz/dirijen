import { type DragEvent, useState } from 'react';
import { type DraggedSessionPayload, hasDraggedSessionType, readDraggedSession } from './session-drag.ts';

export interface SessionDropTargetResult {
  readonly dropActive: boolean;
  readonly setDropActive: (active: boolean) => void;
  readonly dropProps: {
    readonly onDragEnter: (event: DragEvent<HTMLElement>) => void;
    readonly onDragOver: (event: DragEvent<HTMLElement>) => void;
    readonly onDragLeave: (event: DragEvent<HTMLElement>) => void;
    readonly onDrop: (event: DragEvent<HTMLElement>) => void;
  };
}

/**
 * Shared HTML5 session drag-and-drop target behavior so sidebar pane cards,
 * empty grid slots, and filled pane cells share identical drag highlight and
 * payload parsing logic.
 */
export function useSessionDropTarget(
  onDropSession?: (payload: DraggedSessionPayload) => void,
): SessionDropTargetResult {
  const [dropActive, setDropActive] = useState(false);

  return {
    dropActive,
    setDropActive,
    dropProps: {
      onDragEnter: (event) => {
        if (!hasDraggedSessionType(event.dataTransfer)) return;
        event.preventDefault();
        setDropActive(true);
      },
      onDragOver: (event) => {
        if (!hasDraggedSessionType(event.dataTransfer)) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = 'move';
        if (!dropActive) setDropActive(true);
      },
      onDragLeave: (event) => {
        const next = event.relatedTarget as Node | null;
        if (next && event.currentTarget.contains(next)) return;
        setDropActive(false);
      },
      onDrop: (event) => {
        setDropActive(false);
        const payload = readDraggedSession(event.dataTransfer);
        if (!payload) return;
        event.preventDefault();
        onDropSession?.(payload);
      },
    },
  };
}
