/**
 * Pure reducer for annotation editor state: history, tool/style selection,
 * selection/note-editor targets, canvas note, and the transient drag preview.
 * No React or DOM dependencies, so the editor invariants are unit-testable.
 */
import {
  DEFAULT_ANNOTATION_COLOR,
  DEFAULT_ANNOTATION_STROKE_WIDTH,
  DEFAULT_ANNOTATION_TOOL,
  type PreviewState,
  type ToolId,
} from './editor-helpers.ts';
import {
  type AnnotationHistory,
  commitAnnotationHistory,
  createAnnotationHistory,
  redoAnnotationHistory,
  undoAnnotationHistory,
} from './geometry.ts';
import { markText, setMarkText } from './mark-kinds.ts';
import type { AnnotationColor, AnnotationMark } from './types.ts';

export interface AnnotationEditorState {
  readonly history: AnnotationHistory<readonly AnnotationMark[]>;
  readonly tool: ToolId;
  readonly color: AnnotationColor;
  readonly strokeWidth: number;
  readonly selectedId: string | null;
  readonly noteEditorId: string | null;
  readonly generalNote: string;
  readonly preview: PreviewState | null;
}

export type AnnotationEditorAction =
  | { readonly type: 'reset'; readonly marks: readonly AnnotationMark[] }
  | { readonly type: 'set-preview'; readonly preview: PreviewState | null }
  | { readonly type: 'choose-tool'; readonly tool: ToolId }
  | { readonly type: 'select-hit'; readonly markId: string | null }
  | { readonly type: 'select-mark'; readonly markId: string }
  | { readonly type: 'open-note'; readonly markId: string }
  | { readonly type: 'close-note' }
  | { readonly type: 'set-general-note'; readonly note: string }
  | {
      readonly type: 'commit-marks';
      readonly marks: readonly AnnotationMark[];
      readonly selectedId?: string | null;
      readonly tool?: ToolId;
      readonly noteEditorId?: string | null;
    }
  | { readonly type: 'undo' }
  | { readonly type: 'redo' }
  | { readonly type: 'delete-mark'; readonly markId: string }
  | { readonly type: 'delete-selected' }
  | { readonly type: 'clear-marks' }
  | { readonly type: 'update-text-mark'; readonly markId: string; readonly text: string }
  | { readonly type: 'update-mark-note'; readonly markId: string; readonly note: string }
  | { readonly type: 'update-selected-color'; readonly color: AnnotationColor }
  | { readonly type: 'update-selected-stroke'; readonly width: number }
  | { readonly type: 'drop-missing-targets' };

export function createAnnotationEditorState(
  initialMarks: readonly AnnotationMark[] = [],
): AnnotationEditorState {
  return {
    history: createAnnotationHistory(initialMarks),
    tool: DEFAULT_ANNOTATION_TOOL,
    color: DEFAULT_ANNOTATION_COLOR,
    strokeWidth: DEFAULT_ANNOTATION_STROKE_WIDTH,
    selectedId: null,
    noteEditorId: null,
    generalNote: '',
    preview: null,
  };
}

function hasMark(marks: readonly AnnotationMark[], markId: string | null): boolean {
  return markId !== null && marks.some((mark) => mark.id === markId);
}

function reconcileTargets(
  state: Pick<AnnotationEditorState, 'selectedId' | 'noteEditorId'>,
  marks: readonly AnnotationMark[],
): { readonly selectedId: string | null; readonly noteEditorId: string | null } {
  return {
    selectedId: hasMark(marks, state.selectedId) ? state.selectedId : null,
    noteEditorId: hasMark(marks, state.noteEditorId) ? state.noteEditorId : null,
  };
}

function withHistory(
  state: AnnotationEditorState,
  history: AnnotationHistory<readonly AnnotationMark[]>,
): AnnotationEditorState {
  const targets = reconcileTargets(state, history.present);
  return { ...state, history, ...targets };
}

function commitMarks(
  state: AnnotationEditorState,
  marks: readonly AnnotationMark[],
  options: {
    readonly selectedId?: string | null;
    readonly noteEditorId?: string | null;
    readonly tool?: ToolId;
  } = {},
): AnnotationEditorState {
  const history = commitAnnotationHistory(state.history, marks);
  const targets = reconcileTargets(state, marks);
  return {
    ...state,
    history,
    selectedId: options.selectedId !== undefined ? options.selectedId : targets.selectedId,
    noteEditorId: options.noteEditorId !== undefined ? options.noteEditorId : targets.noteEditorId,
    tool: options.tool !== undefined ? options.tool : state.tool,
  };
}

export function annotationEditorReducer(
  state: AnnotationEditorState,
  action: AnnotationEditorAction,
): AnnotationEditorState {
  switch (action.type) {
    case 'reset':
      return createAnnotationEditorState(action.marks);
    case 'set-preview':
      return { ...state, preview: action.preview };
    case 'choose-tool':
      return { ...state, tool: action.tool, noteEditorId: null };
    case 'select-hit':
      return {
        ...state,
        selectedId: action.markId,
        noteEditorId:
          action.markId !== null && state.noteEditorId === action.markId ? state.noteEditorId : null,
      };
    case 'select-mark':
      return {
        ...state,
        selectedId: action.markId,
        tool: 'select',
        noteEditorId: state.noteEditorId === action.markId ? state.noteEditorId : null,
      };
    case 'open-note':
      return { ...state, selectedId: action.markId, tool: 'select', noteEditorId: action.markId };
    case 'close-note':
      if (state.noteEditorId === null) return state;
      return { ...state, noteEditorId: null };
    case 'set-general-note':
      return { ...state, generalNote: action.note };
    case 'commit-marks':
      return commitMarks(state, action.marks, {
        ...(action.selectedId !== undefined ? { selectedId: action.selectedId } : {}),
        ...(action.tool !== undefined ? { tool: action.tool } : {}),
        ...(action.noteEditorId !== undefined ? { noteEditorId: action.noteEditorId } : {}),
      });
    case 'undo':
      return withHistory(state, undoAnnotationHistory(state.history));
    case 'redo':
      return withHistory(state, redoAnnotationHistory(state.history));
    case 'delete-mark': {
      const present = state.history.present;
      if (!present.some((mark) => mark.id === action.markId)) return state;
      return commitMarks(
        state,
        present.filter((mark) => mark.id !== action.markId),
      );
    }
    case 'delete-selected': {
      const selectedId = state.selectedId;
      if (selectedId === null) return state;
      const present = state.history.present;
      if (!present.some((mark) => mark.id === selectedId)) return state;
      return commitMarks(
        state,
        present.filter((mark) => mark.id !== selectedId),
      );
    }
    case 'clear-marks':
      return commitMarks(state, [], { noteEditorId: null });
    case 'update-text-mark': {
      const present = state.history.present;
      const current = present.find((mark) => mark.id === action.markId);
      if (current === undefined) return state;
      const currentText = markText(current);
      if (currentText === undefined || currentText === action.text) return state;
      return commitMarks(
        state,
        present.map((mark) => (mark.id === action.markId ? (setMarkText(mark, action.text) ?? mark) : mark)),
      );
    }
    case 'update-mark-note': {
      const present = state.history.present;
      const current = present.find((mark) => mark.id === action.markId);
      if (current === undefined) return state;
      const nextNote = action.note.trim() === '' ? undefined : action.note;
      if (current.note === nextNote) return state;
      return commitMarks(
        state,
        present.map((mark) =>
          mark.id === action.markId
            ? { ...mark, ...(nextNote === undefined ? { note: undefined } : { note: nextNote }) }
            : mark,
        ),
      );
    }
    case 'update-selected-color': {
      const nextState = { ...state, color: action.color };
      const selectedId = state.selectedId;
      if (selectedId === null) return nextState;
      const present = state.history.present;
      const current = present.find((mark) => mark.id === selectedId);
      if (current === undefined || current.color === action.color) return nextState;
      const history = commitAnnotationHistory(
        state.history,
        present.map((mark) => (mark.id === selectedId ? { ...mark, color: action.color } : mark)),
      );
      const targets = reconcileTargets(state, history.present);
      return { ...nextState, history, ...targets };
    }
    case 'update-selected-stroke': {
      const nextState = { ...state, strokeWidth: action.width };
      const selectedId = state.selectedId;
      if (selectedId === null) return nextState;
      const present = state.history.present;
      const current = present.find((mark) => mark.id === selectedId);
      if (current === undefined || current.strokeWidth === action.width) return nextState;
      const history = commitAnnotationHistory(
        state.history,
        present.map((mark) => (mark.id === selectedId ? { ...mark, strokeWidth: action.width } : mark)),
      );
      const targets = reconcileTargets(state, history.present);
      return { ...nextState, history, ...targets };
    }
    case 'drop-missing-targets': {
      const targets = reconcileTargets(state, state.history.present);
      if (targets.selectedId === state.selectedId && targets.noteEditorId === state.noteEditorId) {
        return state;
      }
      return { ...state, ...targets };
    }
  }
}

export function resolveEffectiveMarks(
  marks: readonly AnnotationMark[],
  preview: PreviewState | null,
): readonly AnnotationMark[] {
  if (preview === null) return marks;
  if (preview.replaceId === undefined) return [...marks, preview.mark];
  return marks.map((mark) => (mark.id === preview.replaceId ? preview.mark : mark));
}

export function resolveSelectedMark(
  effectiveMarks: readonly AnnotationMark[],
  selectedId: string | null,
): AnnotationMark | null {
  if (selectedId === null) return null;
  return effectiveMarks.find((mark) => mark.id === selectedId) ?? null;
}
