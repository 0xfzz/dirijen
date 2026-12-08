import { type DragEvent, useCallback, useEffect, useState } from 'react';
import { type DraggedSessionPayload, hasDraggedSessionType, readDraggedSession } from './session-drag.ts';

export interface SessionDropTargetOptions {
  readonly canAccept?: ((dataTransfer: DataTransfer | null | undefined) => boolean) | undefined;
  readonly fallbackPayload?: DraggedSessionPayload | null | undefined;
  readonly onActiveChange?: ((active: boolean) => void) | undefined;
}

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
 * Shared HTML5 session drag-and-drop target behavior so sidebar workspace groups,
 * pane cards, empty grid slots, and filled pane cells share identical drag
 * highlight and payload parsing logic.
 */
export function useSessionDropTarget(
  onDropSession?: (payload: DraggedSessionPayload) => void,
  options?: SessionDropTargetOptions,
): SessionDropTargetResult {
  const [dropActive, setDropActiveState] = useState(false);
  const onActiveChange = options?.onActiveChange;

  const setDropActive = useCallback(
    (active: boolean): void => {
      setDropActiveState((prev) => {
        if (prev !== active) onActiveChange?.(active);
        return active;
      });
    },
    [onActiveChange],
  );

  useEffect(() => {
    if (!dropActive) return;
    const clear = (): void => setDropActive(false);
    window.addEventListener('dragend', clear);
    return () => window.removeEventListener('dragend', clear);
  }, [dropActive, setDropActive]);

  const canAccept = (dataTransfer: DataTransfer | null | undefined): boolean => {
    if (options?.canAccept !== undefined) return options.canAccept(dataTransfer);
    return hasDraggedSessionType(dataTransfer);
  };

  return {
    dropActive,
    setDropActive,
    dropProps: {
      onDragEnter: (event) => {
        if (!canAccept(event.dataTransfer)) return;
        event.preventDefault();
        setDropActive(true);
      },
      onDragOver: (event) => {
        if (!canAccept(event.dataTransfer)) return;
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
        const payload = readDraggedSession(event.dataTransfer) ?? options?.fallbackPayload ?? null;
        if (!payload) return;
        if (options?.canAccept !== undefined && !options.canAccept(event.dataTransfer)) return;
        event.preventDefault();
        onDropSession?.(payload);
      },
    },
  };
}
