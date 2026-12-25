/**
 * Generic annotation editor for plugins. It renders a captured screenshot plus
 * marks on a source-pixel canvas, exports a PNG, and hands the snapshot back to
 * the plugin for host attachment + prompt context injection.
 */
import {
  Alert,
  AlertDescription,
  Button,
  Dialog,
  DialogBody,
  DialogClose,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  IconButton,
} from '@dirijen/web-sdk/ui';
import { cn } from '@dirijen/web-sdk/ui/utils';
import {
  ArrowClockwise,
  ArrowCounterClockwise,
  Check,
  FrameCorners,
  SpinnerGap,
  WarningCircle,
} from '@phosphor-icons/react';
import { type KeyboardEvent as ReactKeyboardEvent, useCallback, useEffect, useMemo, useRef } from 'react';
import { AnnotationCanvasOverlay } from './canvas-overlay.tsx';
import { resolveAnnotationEditorPorts } from './dom-ports.ts';
import {
  ANNOTATION_CANVAS_CLASS,
  type AnnotationEditorProps,
  TOOL_SPECS,
  type ToolId,
} from './editor-helpers.ts';
import { AnnotationDesignPanel } from './editor-panel.tsx';
import type { AnnotationColor } from './types.ts';
import { useAnnotationEditorState } from './use-annotation-editor-state.ts';
import { useAnnotationImage } from './use-annotation-image.ts';
import { useAnnotationPointer } from './use-annotation-pointer.ts';
import { useAnnotationShortcuts } from './use-annotation-shortcuts.ts';
import { useCanvasMeasurement } from './use-canvas-measurement.ts';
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
  ports,
  onCancel,
  onApply,
}: AnnotationEditorProps<TTarget, TSurface>) {
  const editorPorts = useMemo(() => resolveAnnotationEditorPorts(ports), [ports]);
  const { state, stateRef, previewRef, effectiveMarks, selectedMark, showPreview, dispatch } =
    useAnnotationEditorState(open, initialMarks);
  const marks = state.history.present;
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const image = useAnnotationImage({ open, imageSrc, loader: editorPorts.images });
  const { loadedImage, loadingImage } = image;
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
  const selectMark = (markId: string): void => {
    dispatch({ type: 'select-mark', markId });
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
  }, [image.clearError, open, pngExport.clearError]);

  const shownError = pngExport.error ?? image.error ?? error ?? null;
  const headerInfo = header(target);
  const noteCount = marks.filter((mark) => (mark.note?.trim() ?? '') !== '').length;
  const dimensions = `${Math.round(imageSize.width)} × ${Math.round(imageSize.height)} px`;
  const selectedColor = selectedMark?.color ?? state.color;
  const selectedStroke = selectedMark?.strokeWidth ?? state.strokeWidth;

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen && !busy && !exporting) onCancel();
      }}
      size="wide"
      className="h-[min(800px,calc(var(--app-viewport-height,100dvh)-32px))] w-[min(1180px,calc(100vw-32px))] max-h-none max-w-none rounded-2xl touch-or-compact:h-auto touch-or-compact:max-h-[min(92dvh,calc(var(--app-viewport-height,100dvh)-24px))]"
    >
      <DialogHeader className="gap-3 px-4 py-2.5">
        <div className="flex min-w-0 flex-1 items-center gap-2.5">
          <span className="hidden size-8 shrink-0 items-center justify-center rounded-lg border border-border bg-muted/60 text-foreground sm:flex">
            <FrameCorners size={16} aria-hidden="true" />
          </span>
          <div className="min-w-0 flex-1">
            <DialogTitle className="text-ui-lg">{headerInfo.heading}</DialogTitle>
            <p className="m-0 truncate text-ui-xs text-muted-foreground" title={headerInfo.metaTitle}>
              {headerInfo.metaText}
            </p>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <IconButton
            label="Undo"
            variant="ghost"
            size="icon-sm"
            disabled={state.history.past.length === 0}
            onClick={undo}
          >
            <ArrowCounterClockwise size={15} aria-hidden="true" />
          </IconButton>
          <IconButton
            label="Redo"
            variant="ghost"
            size="icon-sm"
            disabled={state.history.future.length === 0}
            onClick={redo}
          >
            <ArrowClockwise size={15} aria-hidden="true" />
          </IconButton>
          <div className="mx-1 h-5 w-px bg-border" aria-hidden="true" />
          <DialogClose
            label="Close annotation editor"
            onClick={() => {
              if (!busy && !exporting) onCancel();
            }}
          />
        </div>
      </DialogHeader>
      <DialogBody className="flex min-h-0 flex-1 flex-col gap-0 overflow-y-auto overscroll-contain p-0 sm:overflow-hidden">
        {shownError !== null ? (
          <div className="shrink-0 px-3 pt-3">
            <Alert variant="destructive" size="compact">
              <WarningCircle size={16} aria-hidden="true" />
              <AlertDescription className="break-words">{shownError}</AlertDescription>
            </Alert>
          </div>
        ) : null}

        <div className="flex min-h-0 flex-1 flex-col sm:flex-row">
          <div
            className="flex shrink-0 items-center gap-1 overflow-x-auto border-b border-border bg-card/95 p-1.5 sm:w-14 sm:flex-col sm:overflow-visible sm:border-b-0 sm:border-r sm:p-2"
            role="toolbar"
            aria-label="Annotation tools"
          >
            {TOOL_SPECS.map((spec) => {
              const ToolIcon = spec.icon;
              return (
                <IconButton
                  key={spec.id}
                  label={spec.label}
                  variant={state.tool === spec.id ? 'default' : 'ghost'}
                  size="icon-sm"
                  aria-pressed={state.tool === spec.id}
                  onClick={() => {
                    chooseTool(spec.id);
                  }}
                >
                  <ToolIcon size={16} aria-hidden="true" />
                </IconButton>
              );
            })}
          </div>

          <div className="relative flex min-h-[260px] min-w-0 flex-1 flex-col bg-muted/35">
            <div
              className="relative flex min-h-0 flex-1 items-center justify-center overflow-auto p-4 sm:p-6"
              style={{
                backgroundImage: 'radial-gradient(var(--border) 1px, transparent 1px)',
                backgroundSize: '18px 18px',
              }}
            >
              {loadingImage ? (
                <SpinnerGap size={24} className="animate-spin text-muted-foreground" aria-hidden="true" />
              ) : (
                <div className="relative inline-block max-w-full">
                  <canvas
                    ref={canvasRef}
                    tabIndex={0}
                    data-slot={canvasDataSlot}
                    aria-label={canvasAriaLabel}
                    className={cn(
                      ANNOTATION_CANVAS_CLASS,
                      'block max-h-[min(64vh,640px)] max-w-full touch-none rounded-lg shadow-elev-2 select-none',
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
                      onDeleteMark={deleteMark}
                      onUpdateNote={updateMarkNote}
                    />
                  ) : null}
                </div>
              )}
            </div>
          </div>

          <AnnotationDesignPanel
            panel={{
              marks,
              selectedMark,
              selectedColor,
              selectedStroke,
              generalNote: state.generalNote,
            }}
            actions={{
              onGeneralNoteChange: setGeneralNote,
              onUpdateTextMark: updateTextMark,
              onUpdateMarkNote: updateMarkNote,
              onUpdateSelectedColor: updateSelectedColor,
              onUpdateSelectedStroke: updateSelectedStroke,
              onDeleteSelected: deleteSelected,
              onOpenNoteEditor: openNoteEditor,
              onClearMarks: clearMarks,
              onSelectMark: selectMark,
              onDeleteMark: deleteMark,
            }}
          />
        </div>
      </DialogBody>
      <DialogFooter className="justify-between gap-3 px-4 py-2.5">
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-ui-xs text-muted-foreground">
          <span>
            {marks.length === 0
              ? 'Choose a tool and draw on the screenshot.'
              : `${marks.length} shape${marks.length === 1 ? '' : 's'} · ${noteCount} note${noteCount === 1 ? '' : 's'}`}
          </span>
          <span className="hidden sm:inline">{dimensions}</span>
        </div>
        <div className="flex items-center gap-2">
          <Button type="button" variant="outline" size="xs" disabled={busy || exporting} onClick={onCancel}>
            Cancel
          </Button>
          <Button
            type="button"
            size="xs"
            disabled={busy || exporting || loadedImage === null}
            onClick={() => void pngExport.apply()}
          >
            {exporting || busy ? (
              <SpinnerGap size={14} className="animate-spin" aria-hidden="true" />
            ) : (
              <Check size={14} aria-hidden="true" />
            )}
            Attach to chat
          </Button>
        </div>
      </DialogFooter>
    </Dialog>
  );
}
