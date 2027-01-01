/**
 * Native full-viewport quick-markup studio for plugins. Renders a captured
 * screenshot with numbered comment pins and minimal chrome: one 48 px top bar,
 * one floating bottom pill, an inline note popover on the active mark, and an
 * optional closed-by-default Notes drawer.
 */
import {
  Alert,
  AlertDescription,
  Button,
  Dialog,
  DialogBody,
  DialogHeader,
  DialogTitle,
  IconButton,
  Spinner,
} from '@dirijen/web-sdk/ui';
import { cn } from '@dirijen/web-sdk/ui/utils';
import { ArrowClockwise, ArrowCounterClockwise, WarningCircle } from '@phosphor-icons/react';
import {
  type KeyboardEvent as ReactKeyboardEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { AttachActionControl } from './attach-action-control.tsx';
import { AnnotationCanvasOverlay } from './canvas-overlay.tsx';
import { resolveAnnotationEditorPorts } from './dom-ports.ts';
import {
  ANNOTATION_CANVAS_CLASS,
  type AnnotationAttachDestination,
  type AnnotationEditorProps,
  type ToolId,
} from './editor-helpers.ts';
import { AnnotationNotesPanel } from './editor-panel.tsx';
import { AnnotationToolbar } from './editor-toolbar.tsx';
import type { AnnotationColor } from './types.ts';
import { useAnnotationEditorState } from './use-annotation-editor-state.ts';
import { useAnnotationImage } from './use-annotation-image.ts';
import { useAnnotationPointer } from './use-annotation-pointer.ts';
import { useAnnotationShortcuts } from './use-annotation-shortcuts.ts';
import { useCanvasMeasurement, useFittedBox } from './use-canvas-measurement.ts';
import { useCanvasRenderer } from './use-canvas-renderer.ts';
import { usePngExport } from './use-png-export.ts';

export function AnnotationEditor<TTarget, TSurface extends string = string>({
  open,
  imageSrc,
  imageSize,
  target,
  surface,
  header,
  canvasDataSlot,
  canvasAriaLabel,
  canvasClassName,
  initialMarks,
  busy = false,
  error,
  attachTargets,
  ports,
  onCancel,
  onApply,
}: AnnotationEditorProps<TTarget, TSurface>) {
  const editorPorts = useMemo(() => resolveAnnotationEditorPorts(ports), [ports]);
  const { state, stateRef, previewRef, effectiveMarks, selectedMark, showPreview, dispatch } =
    useAnnotationEditorState(open, initialMarks);
  const marks = state.history.present;
  const [notesOpen, setNotesOpen] = useState(false);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const image = useAnnotationImage({ open, imageSrc, loader: editorPorts.images });
  const { loadedImage, loadingImage } = image;
  const fittedBox = useFittedBox(open, stageRef, imageSize);
  const canvasDisplay = useCanvasMeasurement({
    open,
    loadedImage,
    canvasRef,
    measurement: editorPorts.measurement,
  });
  useCanvasRenderer({
    open,
    canvasRef,
    loadedImage,
    renderer: editorPorts.renderer,
    marks: effectiveMarks,
    imageSize,
    selectedId: state.selectedId,
  });
  const getMarks = useCallback(() => stateRef.current.history.present, [stateRef]);
  const pngExport = usePngExport({
    png: editorPorts.png,
    loadedImage,
    canvasRef,
    imageSize,
    surface,
    target,
    busy,
    generalNote: state.generalNote,
    getMarks,
    onApply,
  });
  const { exporting } = pngExport;
  const pointer = useAnnotationPointer({
    open,
    busy,
    exporting,
    loadedImage,
    imageSize,
    ids: editorPorts.ids,
    stateRef,
    previewRef,
    showPreview,
    dispatch,
    resetKey: initialMarks,
  });

  const undo = (): void => {
    dispatch({ type: 'undo' });
  };
  const redo = (): void => {
    dispatch({ type: 'redo' });
  };
  const deleteSelected = (): void => {
    dispatch({ type: 'delete-selected' });
  };
  const deleteMark = (markId: string): void => {
    dispatch({ type: 'delete-mark', markId });
  };
  const clearMarks = (): void => {
    dispatch({ type: 'clear-marks' });
  };
  const openNoteEditor = (markId: string): void => {
    dispatch({ type: 'open-note', markId });
  };
  const closeNoteEditor = (): void => {
    dispatch({ type: 'close-note' });
  };
  const selectMarkAndEdit = (markId: string): void => {
    dispatch({ type: 'open-note', markId });
  };
  const chooseTool = (nextTool: ToolId): void => {
    dispatch({ type: 'choose-tool', tool: nextTool });
  };
  const setGeneralNote = (note: string): void => {
    dispatch({ type: 'set-general-note', note });
  };
  const updateTextMark = (markId: string, text: string): void => {
    dispatch({ type: 'update-text-mark', markId, text });
  };
  const updateMarkNote = (markId: string, note: string): void => {
    dispatch({ type: 'update-mark-note', markId, note });
  };
  const updateSelectedColor = (nextColor: AnnotationColor): void => {
    dispatch({ type: 'update-selected-color', color: nextColor });
  };
  const updateSelectedStroke = (nextWidth: number): void => {
    dispatch({ type: 'update-selected-stroke', width: nextWidth });
  };
  const attach = (destination?: AnnotationAttachDestination): void => {
    if (busy || exporting || loadedImage === null) return;
    if (destination !== undefined) attachTargets?.onSelect(destination);
    void pngExport.apply();
  };

  useAnnotationShortcuts({
    open,
    busy,
    exporting,
    noteEditorOpen: state.noteEditorId !== null,
    hasSelection: state.selectedId !== null,
    keyboard: editorPorts.keyboard,
    handlers: {
      closeNote: closeNoteEditor,
      cancel: onCancel,
      attach,
      undo,
      redo,
      deleteSelected,
      selectTool: chooseTool,
    },
  });

  useEffect(() => {
    if (!open) return;
    image.clearError();
    pngExport.clearError();
    setNotesOpen(false);
  }, [image.clearError, open, pngExport.clearError]);

  const shownError = pngExport.error ?? image.error ?? error ?? null;
  const headerInfo = header(target);
  const selectedColor = selectedMark?.color ?? state.color;
  const selectedStroke = selectedMark?.strokeWidth ?? state.strokeWidth;
  const notesCount = marks.length + (state.generalNote.trim() !== '' ? 1 : 0);

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen && !busy && !exporting) onCancel();
      }}
      size="wide"
      className="inset-0 m-0 h-dvh max-h-none w-screen max-w-none rounded-none border-0 bg-background shadow-none touch-or-compact:mt-0 touch-or-compact:h-dvh touch-or-compact:max-h-none touch-or-compact:w-screen touch-or-compact:rounded-none touch-or-compact:shadow-none"
    >
      <DialogHeader className="h-12 shrink-0 gap-3 border-b border-border-subtle bg-background px-3 py-0 pt-[env(safe-area-inset-top)] sm:px-4">
        <div className="flex min-w-0 flex-1 items-baseline gap-2.5">
          <DialogTitle className="shrink-0 type-label text-foreground">{headerInfo.heading}</DialogTitle>
          <p
            className="m-0 hidden min-w-0 truncate type-caption text-muted-foreground sm:block"
            title={headerInfo.metaTitle}
          >
            {headerInfo.metaText}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <IconButton
            label="Undo (Ctrl+Z)"
            variant="ghost"
            size="icon-sm"
            disabled={state.history.past.length === 0}
            onClick={undo}
          >
            <ArrowCounterClockwise size={15} aria-hidden="true" />
          </IconButton>
          <IconButton
            label="Redo (Ctrl+Shift+Z)"
            variant="ghost"
            size="icon-sm"
            disabled={state.history.future.length === 0}
            onClick={redo}
          >
            <ArrowClockwise size={15} aria-hidden="true" />
          </IconButton>
          <span className="mx-0.5 hidden h-5 w-px bg-border-subtle sm:block" aria-hidden="true" />
          <Button type="button" variant="ghost" size="sm" disabled={busy || exporting} onClick={onCancel}>
            Cancel
          </Button>
          <AttachActionControl
            busy={exporting || busy}
            disabled={busy || exporting || loadedImage === null}
            attachTargets={attachTargets}
            onAttach={attach}
          />
        </div>
      </DialogHeader>

      <DialogBody className="relative flex min-h-0 flex-1 flex-col gap-0 overflow-hidden bg-surface-subtle/40 p-0">
        {shownError !== null ? (
          <div className="shrink-0 px-3 pt-3 sm:px-4">
            <Alert variant="destructive" size="compact">
              <WarningCircle size={16} aria-hidden="true" />
              <AlertDescription className="break-words">{shownError}</AlertDescription>
            </Alert>
          </div>
        ) : null}

        <div className="relative flex min-h-0 flex-1 overflow-hidden">
          <div className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
            <div className="relative flex min-h-0 min-w-0 flex-1 overflow-hidden p-3 sm:p-6">
              <div
                ref={stageRef}
                className="relative flex min-h-0 min-w-0 flex-1 items-center justify-center"
              >
                {loadingImage ? (
                  <Spinner size={24} label="Loading screenshot" />
                ) : (
                  <div
                    className="relative shrink-0"
                    style={
                      fittedBox !== null ? { width: fittedBox.width, height: fittedBox.height } : undefined
                    }
                  >
                    <canvas
                      ref={canvasRef}
                      tabIndex={0}
                      data-slot={canvasDataSlot}
                      aria-label={canvasAriaLabel}
                      className={cn(
                        ANNOTATION_CANVAS_CLASS,
                        'block size-full touch-none rounded-lg shadow-elev-2 select-none',
                        canvasClassName,
                      )}
                      onPointerDown={pointer.onPointerDown}
                      onPointerMove={pointer.onPointerMove}
                      onPointerUp={pointer.finishPointer}
                      onPointerCancel={pointer.finishPointer}
                      onDoubleClick={pointer.onDoubleClick}
                      onKeyDown={(event: ReactKeyboardEvent<HTMLCanvasElement>) => {
                        if (event.key === 'Enter' && selectedMark !== null) {
                          event.preventDefault();
                          openNoteEditor(selectedMark.id);
                        }
                      }}
                    />
                    {loadedImage !== null ? (
                      <AnnotationCanvasOverlay
                        imageSize={imageSize}
                        display={canvasDisplay}
                        marks={effectiveMarks}
                        selectedMark={selectedMark}
                        noteEditorId={state.noteEditorId}
                        onOpenNote={openNoteEditor}
                        onCloseNote={closeNoteEditor}
                        onAttach={attach}
                        onDeleteMark={deleteMark}
                        onUpdateNote={updateMarkNote}
                        onUpdateTextMark={updateTextMark}
                      />
                    ) : null}
                  </div>
                )}
              </div>
            </div>

            <div className="relative z-20 flex shrink-0 flex-col items-center gap-2 px-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:pb-4">
              {marks.length === 0 && !loadingImage && state.tool === 'pin' ? (
                <div className="pointer-events-none rounded-full border border-border-subtle bg-card px-3 py-1 type-caption text-muted-foreground shadow-elev-1">
                  Click anywhere to drop a pin
                </div>
              ) : null}
              <AnnotationToolbar
                tool={state.tool}
                selectedColor={selectedColor}
                selectedStroke={selectedStroke}
                notesCount={notesCount}
                notesOpen={notesOpen}
                onSelectTool={chooseTool}
                onSelectColor={updateSelectedColor}
                onSelectStroke={updateSelectedStroke}
                onToggleNotes={() => setNotesOpen((prev) => !prev)}
              />
            </div>
          </div>

          {notesOpen ? (
            <AnnotationNotesPanel
              marks={marks}
              selectedMark={selectedMark}
              generalNote={state.generalNote}
              onGeneralNoteChange={setGeneralNote}
              onSelectMark={selectMarkAndEdit}
              onDeleteMark={deleteMark}
              onClearMarks={clearMarks}
              onClose={() => setNotesOpen(false)}
            />
          ) : null}
        </div>
      </DialogBody>
    </Dialog>
  );
}
