import type { MouseEvent as ReactMouseEvent, PointerEvent as ReactPointerEvent } from 'react';
import { useRef } from 'react';
import {
  DEFAULT_TEXT_MARK_LABEL,
  type DragState,
  markIsMeaningful,
  type PreviewState,
  sourcePointFromClient,
  sourcePointFromPointer,
  type ToolId,
} from './editor-helpers.ts';
import { createAnnotationMarkId } from './editor-logic.ts';
import type { AnnotationEditorAction, AnnotationEditorState } from './editor-state.ts';
import {
  DEFAULT_HIT_TOLERANCE,
  hitTestAnnotationMarks,
  normalizeAnnotationMark,
  translateAnnotationMark,
} from './geometry.ts';
import { createAnnotationMark, resizeAnnotationMark } from './mark-kinds.ts';
import type { AnnotationEditorPorts, LoadedAnnotationImage } from './ports.ts';
import type { AnnotationMark, AnnotationSize } from './types.ts';

export interface UseAnnotationPointerOptions {
  readonly open: boolean;
  readonly busy: boolean;
  readonly exporting: boolean;
  readonly loadedImage: LoadedAnnotationImage | null;
  readonly imageSize: AnnotationSize;
  readonly ids: AnnotationEditorPorts['ids'];
  readonly stateRef: { readonly current: AnnotationEditorState };
  readonly previewRef: { readonly current: PreviewState | null };
  readonly showPreview: (preview: PreviewState | null) => void;
  readonly dispatch: (action: AnnotationEditorAction) => void;
  readonly resetKey?: readonly AnnotationMark[] | undefined;
}

export interface AnnotationPointerHandlers {
  readonly onPointerDown: (event: ReactPointerEvent<HTMLCanvasElement>) => void;
  readonly onPointerMove: (event: ReactPointerEvent<HTMLCanvasElement>) => void;
  readonly finishPointer: () => void;
  readonly onDoubleClick: (event: ReactMouseEvent<HTMLCanvasElement>) => void;
}

/** Pointer drawing, moving, and hit testing through mark-kind create/resize specs. */
export function useAnnotationPointer({
  open,
  busy,
  exporting,
  loadedImage,
  imageSize,
  ids,
  stateRef,
  previewRef,
  showPreview,
  dispatch,
  resetKey,
}: UseAnnotationPointerOptions): AnnotationPointerHandlers {
  const dragRef = useRef<{
    readonly open: boolean;
    readonly resetKey: readonly AnnotationMark[] | undefined;
    readonly drag: DragState | null;
  }>({ open, resetKey, drag: null });

  const readDrag = (): DragState | null => {
    const current = dragRef.current;
    if (current.open !== open || current.resetKey !== resetKey) {
      dragRef.current = { open, resetKey, drag: null };
      return null;
    }
    return current.drag;
  };

  const writeDrag = (drag: DragState | null): void => {
    dragRef.current = { open, resetKey, drag };
  };

  const handlePinDown = (
    state: AnnotationEditorState,
    point: { readonly x: number; readonly y: number },
  ): void => {
    const present = state.history.present;
    const hit = hitTestAnnotationMarks(present, point, DEFAULT_HIT_TOLERANCE);
    if (hit !== null) {
      dispatch({ type: 'open-note', markId: hit.id });
      if (hit.type === 'pin') writeDrag({ kind: 'move', id: hit.id, start: point, original: hit });
      return;
    }
    const mark = normalizeAnnotationMark(
      createAnnotationMark('pin', {
        id: createAnnotationMarkId(ids, 'pin'),
        point,
        color: state.color,
        strokeWidth: state.strokeWidth,
      }),
      imageSize,
    );
    dispatch({
      type: 'commit-marks',
      marks: [...present, mark],
      selectedId: mark.id,
      tool: 'pin',
      noteEditorId: mark.id,
    });
  };

  const handleTextDown = (
    state: AnnotationEditorState,
    point: { readonly x: number; readonly y: number },
  ): void => {
    const mark = createAnnotationMark('text', {
      id: createAnnotationMarkId(ids, 'text'),
      point,
      color: state.color,
      strokeWidth: state.strokeWidth,
      text: DEFAULT_TEXT_MARK_LABEL,
    });
    dispatch({
      type: 'commit-marks',
      marks: [...state.history.present, normalizeAnnotationMark(mark, imageSize)],
      selectedId: mark.id,
      tool: 'select',
      noteEditorId: mark.id,
    });
  };

  const onPointerDown = (event: ReactPointerEvent<HTMLCanvasElement>): void => {
    if (busy || exporting || loadedImage === null) return;
    const point = sourcePointFromPointer(event, imageSize);
    if (point === null) return;
    event.currentTarget.focus({ preventScroll: true });
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // Pointer capture is best-effort.
    }
    const state = stateRef.current;
    if (state.tool === 'select') {
      const hit = hitTestAnnotationMarks(state.history.present, point, DEFAULT_HIT_TOLERANCE);
      dispatch({ type: 'select-hit', markId: hit?.id ?? null });
      if (hit !== null) writeDrag({ kind: 'move', id: hit.id, start: point, original: hit });
      return;
    }
    if (state.tool === 'pin') {
      handlePinDown(state, point);
      return;
    }
    if (state.tool === 'text') {
      handleTextDown(state, point);
      return;
    }
    dispatch({ type: 'close-note' });
    const tool: Exclude<ToolId, 'select' | 'text' | 'pin'> = state.tool;
    const id = createAnnotationMarkId(ids, tool);
    const mark = createAnnotationMark(tool, {
      id,
      point,
      color: state.color,
      strokeWidth: state.strokeWidth,
    });
    writeDrag({ kind: 'draw', id, tool, start: point, points: [point], mark });
    showPreview({ mark: normalizeAnnotationMark(mark, imageSize) });
  };

  const onPointerMove = (event: ReactPointerEvent<HTMLCanvasElement>): void => {
    const drag = readDrag();
    if (drag === null) return;
    const point = sourcePointFromPointer(event, imageSize);
    if (point === null) return;
    if (drag.kind === 'move') {
      const moved = normalizeAnnotationMark(
        translateAnnotationMark(drag.original, point.x - drag.start.x, point.y - drag.start.y),
        imageSize,
      );
      showPreview({ mark: moved, replaceId: drag.id });
      return;
    }
    drag.points = [...drag.points, point];
    const next = resizeAnnotationMark(drag.mark, {
      start: drag.start,
      point,
      image: imageSize,
      points: drag.points,
    });
    showPreview({ mark: normalizeAnnotationMark(next, imageSize) });
  };

  const finishPointer = (): void => {
    const drag = readDrag();
    writeDrag(null);
    if (drag === null) return;
    const currentPreview = previewRef.current;
    showPreview(null);
    if (currentPreview === null) return;
    const finalMark = normalizeAnnotationMark(currentPreview.mark, imageSize);
    if (!markIsMeaningful(finalMark)) return;
    const present = stateRef.current.history.present;
    if (drag.kind === 'move') {
      dispatch({
        type: 'commit-marks',
        marks: present.map((mark) => (mark.id === drag.id ? finalMark : mark)),
      });
      return;
    }
    dispatch({
      type: 'commit-marks',
      marks: [...present, finalMark],
      selectedId: finalMark.id,
    });
  };

  const onDoubleClick = (event: ReactMouseEvent<HTMLCanvasElement>): void => {
    if (busy || exporting || loadedImage === null) return;
    const point = sourcePointFromClient(event.currentTarget, event.clientX, event.clientY, imageSize);
    if (point === null) return;
    const hit = hitTestAnnotationMarks(stateRef.current.history.present, point, DEFAULT_HIT_TOLERANCE);
    if (hit === null) return;
    event.preventDefault();
    dispatch({ type: 'open-note', markId: hit.id });
  };

  return { onPointerDown, onPointerMove, finishPointer, onDoubleClick };
}
