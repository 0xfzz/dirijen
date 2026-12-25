import { useCallback, useEffect, useMemo, useReducer, useRef } from 'react';
import type { PreviewState } from './editor-helpers.ts';
import {
  type AnnotationEditorAction,
  type AnnotationEditorState,
  annotationEditorReducer,
  createAnnotationEditorState,
  resolveEffectiveMarks,
  resolveSelectedMark,
} from './editor-state.ts';
import type { AnnotationMark } from './types.ts';

export interface AnnotationEditorStateHook {
  readonly state: AnnotationEditorState;
  readonly stateRef: { current: AnnotationEditorState };
  readonly previewRef: { current: PreviewState | null };
  readonly effectiveMarks: readonly AnnotationMark[];
  readonly selectedMark: AnnotationMark | null;
  readonly showPreview: (preview: PreviewState | null) => void;
  readonly dispatch: (action: AnnotationEditorAction) => void;
}

export function useAnnotationEditorState(
  open: boolean,
  initialMarks?: readonly AnnotationMark[],
): AnnotationEditorStateHook {
  const [state, dispatch] = useReducer(annotationEditorReducer, initialMarks, (marks) =>
    createAnnotationEditorState(marks ?? []),
  );
  const stateRef = useRef(state);
  stateRef.current = state;
  const previewRef = useRef<PreviewState | null>(null);

  useEffect(() => {
    if (!open) return;
    previewRef.current = null;
    dispatch({ type: 'reset', marks: initialMarks ?? [] });
  }, [open, initialMarks]);

  useEffect(() => {
    if (!open) return;
    const present = state.history.present;
    const selectedMissing =
      state.selectedId !== null && !present.some((mark) => mark.id === state.selectedId);
    const noteMissing =
      state.noteEditorId !== null && !present.some((mark) => mark.id === state.noteEditorId);
    if (selectedMissing || noteMissing) dispatch({ type: 'drop-missing-targets' });
  }, [open, state.history.present, state.noteEditorId, state.selectedId]);

  const effectiveMarks = useMemo(
    () => resolveEffectiveMarks(state.history.present, state.preview),
    [state.history.present, state.preview],
  );
  const selectedMark = useMemo(
    () => resolveSelectedMark(effectiveMarks, state.selectedId),
    [effectiveMarks, state.selectedId],
  );
  const showPreview = useCallback((preview: PreviewState | null): void => {
    previewRef.current = preview;
    dispatch({ type: 'set-preview', preview });
  }, []);

  return { state, stateRef, previewRef, effectiveMarks, selectedMark, showPreview, dispatch };
}
