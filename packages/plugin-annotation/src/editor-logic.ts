/**
 * Pure editor logic and orchestration helpers around injected browser ports.
 * This module never touches browser/DOM globals, so tests can fake image load,
 * PNG export, canvas render/measurement, keyboard events, and ID generation.
 */
import { makeMarkId, TOOL_BY_SHORTCUT, type ToolId } from './editor-helpers.ts';
import type {
  CanvasLike,
  CanvasMeasurementPort,
  CanvasRendererPort,
  EditorKeyboardEvent,
  IdGeneratorPort,
  ImageLoaderPort,
  KeyboardPort,
  LoadedAnnotationImage,
  MeasurableCanvas,
  PngEncoderPort,
} from './ports.ts';
import type { AnnotationMark, AnnotationSize, AnnotationSnapshot } from './types.ts';

export const ANNOTATION_IMAGE_LOAD_ERROR = 'Could not load the captured screenshot for annotation.';

export function buildAnnotationSnapshot<TTarget, TSurface extends string>(input: {
  readonly surface: TSurface;
  readonly target: TTarget;
  readonly image: AnnotationSize;
  readonly marks: readonly AnnotationMark[];
  readonly generalNote: string;
}): AnnotationSnapshot<TTarget, TSurface> {
  const generalNote = input.generalNote.trim();
  return {
    surface: input.surface,
    target: input.target,
    image: input.image,
    marks: input.marks,
    ...(generalNote !== '' ? { generalNote } : {}),
  };
}

export function createAnnotationMarkId(ids: IdGeneratorPort, prefix: string): string {
  return makeMarkId(prefix, ids);
}

export async function loadAnnotationEditorImage(
  loader: ImageLoaderPort,
  src: string,
  signal?: AbortSignal,
): Promise<LoadedAnnotationImage> {
  try {
    return await loader.load(src, signal === undefined ? {} : { signal });
  } catch {
    throw new Error(ANNOTATION_IMAGE_LOAD_ERROR);
  }
}

export async function exportAnnotationPng(
  encoder: PngEncoderPort,
  image: LoadedAnnotationImage,
  marks: readonly AnnotationMark[],
  size: AnnotationSize,
): Promise<Blob> {
  return encoder.encode({ image, marks, size });
}

export function renderAnnotationCanvas(
  renderer: CanvasRendererPort,
  canvas: CanvasLike,
  image: LoadedAnnotationImage,
  marks: readonly AnnotationMark[],
  size: AnnotationSize,
  selectedId: string | null,
): void {
  renderer.render(canvas, { image, marks, size, selectedId });
}

export function measureAnnotationCanvas(
  measurement: CanvasMeasurementPort,
  canvas: MeasurableCanvas,
): AnnotationSize {
  const measured = measurement.measure(canvas);
  return { width: measured.width, height: measured.height };
}

export type EditorShortcutAction =
  | { readonly kind: 'close-note' }
  | { readonly kind: 'cancel' }
  | { readonly kind: 'attach' }
  | { readonly kind: 'undo' }
  | { readonly kind: 'redo' }
  | { readonly kind: 'delete' }
  | { readonly kind: 'select-tool'; readonly tool: ToolId };

export interface EditorShortcutState {
  readonly noteEditorOpen: boolean;
  readonly busy: boolean;
  readonly exporting: boolean;
  readonly hasSelection: boolean;
}

export interface ResolvedEditorShortcut {
  readonly preventDefault: boolean;
  readonly action: EditorShortcutAction | null;
}

function resolveEscapeShortcut(state: EditorShortcutState): ResolvedEditorShortcut {
  if (state.noteEditorOpen) return { preventDefault: true, action: { kind: 'close-note' } };
  if (!state.busy && !state.exporting) return { preventDefault: true, action: { kind: 'cancel' } };
  return { preventDefault: true, action: null };
}

function resolveToolShortcut(
  event: EditorKeyboardEvent,
  state: EditorShortcutState,
): ResolvedEditorShortcut | null {
  if (event.metaKey || event.ctrlKey || event.altKey) return null;
  const nextTool = TOOL_BY_SHORTCUT.get(event.key.toLowerCase());
  if (nextTool === undefined || state.busy || state.exporting) return null;
  return { preventDefault: true, action: { kind: 'select-tool', tool: nextTool } };
}

export function resolveEditorShortcut(
  event: EditorKeyboardEvent,
  state: EditorShortcutState,
  keyboard: Pick<KeyboardPort, 'isEditableTarget'>,
): ResolvedEditorShortcut | null {
  const mod = event.metaKey || event.ctrlKey;
  if (mod && event.key === 'Enter') {
    return {
      preventDefault: true,
      action: state.busy || state.exporting ? null : { kind: 'attach' },
    };
  }
  if (event.key === 'Escape') return resolveEscapeShortcut(state);
  if (keyboard.isEditableTarget(event.target)) return null;
  if (mod && event.key.toLowerCase() === 'z') {
    return { preventDefault: true, action: { kind: event.shiftKey ? 'redo' : 'undo' } };
  }
  if ((event.key === 'Delete' || event.key === 'Backspace') && state.hasSelection) {
    return { preventDefault: true, action: { kind: 'delete' } };
  }
  return resolveToolShortcut(event, state);
}

export interface EditorShortcutHandlers {
  closeNote(): void;
  cancel(): void;
  attach?(): void;
  undo(): void;
  redo(): void;
  deleteSelected(): void;
  selectTool(tool: ToolId): void;
}

export function bindEditorShortcuts(
  keyboard: KeyboardPort,
  getState: () => EditorShortcutState,
  handlers: EditorShortcutHandlers,
): () => void {
  return keyboard.subscribeKeyDown((event) => {
    const resolved = resolveEditorShortcut(event, getState(), keyboard);
    if (resolved === null) return;
    if (resolved.preventDefault) event.preventDefault();
    const action = resolved.action;
    if (action === null) return;
    switch (action.kind) {
      case 'close-note':
        handlers.closeNote();
        break;
      case 'cancel':
        handlers.cancel();
        break;
      case 'attach':
        handlers.attach?.();
        break;
      case 'undo':
        handlers.undo();
        break;
      case 'redo':
        handlers.redo();
        break;
      case 'delete':
        handlers.deleteSelected();
        break;
      case 'select-tool':
        handlers.selectTool(action.tool);
        break;
    }
  });
}
