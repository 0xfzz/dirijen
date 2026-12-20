/**
 * Generic annotation editor for plugins. It renders a captured screenshot plus
 * marks on a source-pixel canvas, exports a PNG, and hands the snapshot back to
 * the plugin for host attachment + prompt context injection.
 */

import { errorMessage } from '@dirijen/web-sdk';
import {
  Alert,
  AlertDescription,
  Badge,
  Button,
  Dialog,
  DialogBody,
  DialogClose,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  IconButton,
  Input,
  ScrollArea,
  Textarea,
} from '@dirijen/web-sdk/ui';
import { cn } from '@dirijen/web-sdk/ui/utils';
import {
  ArrowClockwise,
  ArrowCounterClockwise,
  Check,
  Cursor,
  FrameCorners,
  Note,
  NotePencil,
  SpinnerGap,
  Stack,
  Trash,
  WarningCircle,
} from '@phosphor-icons/react';
import {
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { AnnotationCanvasOverlay, type AnnotationDisplaySize } from './canvas-overlay.tsx';
import {
  type AnnotationEditorProps,
  COLOR_SPECS,
  colorClass,
  type DragState,
  makeMarkId,
  markIsMeaningful,
  markTypeLabel,
  type PreviewState,
  renderCanvas,
  STROKE_WIDTHS,
  sourcePointFromClient,
  sourcePointFromPointer,
  TOOL_BY_SHORTCUT,
  TOOL_SPECS,
  type ToolId,
} from './editor-helpers.ts';
import {
  type AnnotationHistory,
  commitAnnotationHistory,
  createAnnotationHistory,
  hitTestAnnotationMarks,
  normalizeAnnotationMark,
  rectangleFromPoints,
  redoAnnotationHistory,
  translateAnnotationMark,
  undoAnnotationHistory,
} from './geometry.ts';
import {
  type AnnotationColor,
  type AnnotationMark,
  type AnnotationSnapshot,
  describeAnnotationMark,
} from './types.ts';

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
  onCancel,
  onApply,
}: AnnotationEditorProps<TTarget, TSurface>) {
  const [history, setHistory] = useState<AnnotationHistory<readonly AnnotationMark[]>>(() =>
    createAnnotationHistory(initialMarks ?? []),
  );
  const historyRef = useRef(history);
  historyRef.current = history;
  const [tool, setTool] = useState<ToolId>('arrow');
  const [color, setColor] = useState<AnnotationColor>('red');
  const [strokeWidth, setStrokeWidth] = useState<number>(4);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const selectedIdRef = useRef<string | null>(selectedId);
  selectedIdRef.current = selectedId;
  const [noteEditorId, setNoteEditorId] = useState<string | null>(null);
  const noteEditorIdRef = useRef<string | null>(noteEditorId);
  noteEditorIdRef.current = noteEditorId;
  const [generalNote, setGeneralNote] = useState('');
  const [preview, setPreview] = useState<PreviewState | null>(null);
  const previewRef = useRef<PreviewState | null>(null);
  const dragRef = useRef<DragState | null>(null);
  const [loadedImage, setLoadedImage] = useState<HTMLImageElement | null>(null);
  const [loadingImage, setLoadingImage] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const [canvasDisplay, setCanvasDisplay] = useState<AnnotationDisplaySize>({ width: 0, height: 0 });
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const marks = history.present;
  const effectiveMarks = useMemo(() => {
    if (preview === null) return marks;
    if (preview.replaceId === undefined) return [...marks, preview.mark];
    return marks.map((mark) => (mark.id === preview.replaceId ? preview.mark : mark));
  }, [marks, preview]);
  const selectedMark = useMemo(
    () => (selectedId === null ? null : (effectiveMarks.find((mark) => mark.id === selectedId) ?? null)),
    [effectiveMarks, selectedId],
  );

  const showPreview = useCallback((next: PreviewState | null): void => {
    previewRef.current = next;
    setPreview(next);
  }, []);

  const commitMarks = useCallback((next: readonly AnnotationMark[]): void => {
    const committed = commitAnnotationHistory(historyRef.current, next);
    historyRef.current = committed;
    setHistory(committed);
    const selected = selectedIdRef.current;
    if (selected !== null && !next.some((mark) => mark.id === selected)) setSelectedId(null);
  }, []);

  useEffect(() => {
    if (!open) return;
    const reset = createAnnotationHistory<readonly AnnotationMark[]>(initialMarks ?? []);
    historyRef.current = reset;
    setHistory(reset);
    setSelectedId(null);
    setNoteEditorId(null);
    setGeneralNote('');
    setLocalError(null);
    setPreview(null);
    previewRef.current = null;
    dragRef.current = null;
    setTool('arrow');
    setColor('red');
    setStrokeWidth(4);
    setCanvasDisplay({ width: 0, height: 0 });
  }, [open, initialMarks]);

  useEffect(() => {
    if (!open) {
      setLoadedImage(null);
      setCanvasDisplay({ width: 0, height: 0 });
      return;
    }
    let cancelled = false;
    setLoadingImage(true);
    setLoadedImage(null);
    setLocalError(null);
    const image = new Image();
    image.onload = (): void => {
      if (cancelled) return;
      setLoadedImage(image);
      setLoadingImage(false);
    };
    image.onerror = (): void => {
      if (cancelled) return;
      setLoadingImage(false);
      setLocalError('Could not load the captured screenshot for annotation.');
    };
    image.src = imageSrc;
    return () => {
      cancelled = true;
      image.onload = null;
      image.onerror = null;
    };
  }, [imageSrc, open]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!open || canvas === null || loadedImage === null) return;
    renderCanvas(canvas, loadedImage, effectiveMarks, imageSize, selectedId);
  }, [effectiveMarks, imageSize, loadedImage, open, selectedId]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!open || canvas === null || loadedImage === null) {
      setCanvasDisplay({ width: 0, height: 0 });
      return;
    }
    const measure = (): void => {
      const rect = canvas.getBoundingClientRect();
      const width = Math.round(rect.width * 100) / 100;
      const height = Math.round(rect.height * 100) / 100;
      setCanvasDisplay((current) =>
        current.width === width && current.height === height ? current : { width, height },
      );
    };
    measure();
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', measure);
      return () => window.removeEventListener('resize', measure);
    }
    const observer = new ResizeObserver(measure);
    observer.observe(canvas);
    return () => observer.disconnect();
  }, [loadedImage, open]);

  useEffect(() => {
    if (!open) return;
    if (selectedId !== null && !marks.some((mark) => mark.id === selectedId)) setSelectedId(null);
    if (noteEditorId !== null && !marks.some((mark) => mark.id === noteEditorId)) setNoteEditorId(null);
  }, [marks, noteEditorId, open, selectedId]);

  const undo = useCallback((): void => {
    const next = undoAnnotationHistory(historyRef.current);
    historyRef.current = next;
    setHistory(next);
  }, []);

  const redo = useCallback((): void => {
    const next = redoAnnotationHistory(historyRef.current);
    historyRef.current = next;
    setHistory(next);
  }, []);

  const deleteMark = useCallback(
    (markId: string): void => {
      const present = historyRef.current.present;
      if (!present.some((mark) => mark.id === markId)) return;
      commitMarks(present.filter((mark) => mark.id !== markId));
      setNoteEditorId((current) => (current === markId ? null : current));
    },
    [commitMarks],
  );

  const deleteSelected = useCallback((): void => {
    const id = selectedIdRef.current;
    if (id !== null) deleteMark(id);
  }, [deleteMark]);

  const clearMarks = useCallback((): void => {
    commitMarks([]);
    setNoteEditorId(null);
  }, [commitMarks]);

  const openNoteEditor = useCallback((markId: string): void => {
    setSelectedId(markId);
    setTool('select');
    setNoteEditorId(markId);
  }, []);

  const closeNoteEditor = useCallback((): void => {
    setNoteEditorId(null);
  }, []);

  const selectMark = useCallback((markId: string): void => {
    setSelectedId(markId);
    setTool('select');
    setNoteEditorId((current) => (current === markId ? current : null));
  }, []);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault();
        if (noteEditorIdRef.current !== null) {
          setNoteEditorId(null);
          return;
        }
        if (!busy && !exporting) onCancel();
        return;
      }
      const targetElement = event.target;
      if (targetElement instanceof HTMLInputElement || targetElement instanceof HTMLTextAreaElement) return;
      if (targetElement instanceof HTMLSelectElement) return;
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'z') {
        event.preventDefault();
        if (event.shiftKey) redo();
        else undo();
        return;
      }
      if ((event.key === 'Delete' || event.key === 'Backspace') && selectedIdRef.current !== null) {
        event.preventDefault();
        deleteSelected();
        return;
      }
      if (!event.metaKey && !event.ctrlKey && !event.altKey) {
        const nextTool = TOOL_BY_SHORTCUT.get(event.key.toLowerCase());
        if (nextTool !== undefined && !busy && !exporting) {
          event.preventDefault();
          setTool(nextTool);
          setNoteEditorId(null);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [busy, deleteSelected, exporting, onCancel, open, redo, undo]);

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
    const present = historyRef.current.present;
    if (tool === 'select') {
      const hit = hitTestAnnotationMarks(present, point, 8);
      setSelectedId(hit?.id ?? null);
      if (hit === null) {
        setNoteEditorId(null);
        return;
      }
      setNoteEditorId((current) => (current === hit.id ? current : null));
      dragRef.current = { kind: 'move', id: hit.id, start: point, original: hit };
      return;
    }
    setNoteEditorId(null);
    if (tool === 'text') {
      const mark: AnnotationMark = {
        id: makeMarkId('text'),
        type: 'text',
        x: point.x,
        y: point.y,
        text: 'Label',
        color,
        strokeWidth,
      };
      commitMarks([...present, normalizeAnnotationMark(mark, imageSize)]);
      setSelectedId(mark.id);
      setTool('select');
      return;
    }
    const id = makeMarkId(tool);
    dragRef.current = { kind: 'draw', id, tool, start: point, points: [point] };
    let initial: AnnotationMark;
    if (tool === 'freehand') {
      initial = { id, type: 'freehand', points: [point], color, strokeWidth };
    } else if (tool === 'arrow') {
      initial = { id, type: 'arrow', from: point, to: point, color, strokeWidth };
    } else {
      initial = { id, type: tool, x: point.x, y: point.y, width: 0, height: 0, color, strokeWidth };
    }
    showPreview({ mark: normalizeAnnotationMark(initial, imageSize) });
  };

  const onPointerMove = (event: ReactPointerEvent<HTMLCanvasElement>): void => {
    const drag = dragRef.current;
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
    let next: AnnotationMark;
    if (drag.tool === 'freehand') {
      drag.points = [...drag.points, point];
      next = { id: drag.id, type: 'freehand', points: drag.points, color, strokeWidth };
    } else if (drag.tool === 'arrow') {
      next = { id: drag.id, type: 'arrow', from: drag.start, to: point, color, strokeWidth };
    } else {
      const rect = rectangleFromPoints(drag.start, point, imageSize);
      next = { id: drag.id, type: drag.tool, ...rect, color, strokeWidth };
    }
    showPreview({ mark: normalizeAnnotationMark(next, imageSize) });
  };

  const finishPointer = (): void => {
    const drag = dragRef.current;
    dragRef.current = null;
    if (drag === null) return;
    const currentPreview = previewRef.current;
    showPreview(null);
    if (currentPreview === null) return;
    const finalMark = normalizeAnnotationMark(currentPreview.mark, imageSize);
    if (!markIsMeaningful(finalMark)) return;
    const present = historyRef.current.present;
    if (drag.kind === 'move') {
      commitMarks(present.map((mark) => (mark.id === drag.id ? finalMark : mark)));
      return;
    }
    commitMarks([...present, finalMark]);
    setSelectedId(finalMark.id);
  };

  const onDoubleClick = (event: ReactMouseEvent<HTMLCanvasElement>): void => {
    if (busy || exporting || loadedImage === null) return;
    const point = sourcePointFromClient(event.currentTarget, event.clientX, event.clientY, imageSize);
    if (point === null) return;
    const hit = hitTestAnnotationMarks(historyRef.current.present, point, 8);
    if (hit === null) return;
    event.preventDefault();
    openNoteEditor(hit.id);
  };

  const updateTextMark = (markId: string, text: string): void => {
    const present = historyRef.current.present;
    const current = present.find((mark) => mark.id === markId);
    if (current === undefined || current.type !== 'text' || current.text === text) return;
    commitMarks(
      present.map((mark) => (mark.id === markId && mark.type === 'text' ? { ...mark, text } : mark)),
    );
  };

  const updateMarkNote = (markId: string, note: string): void => {
    const present = historyRef.current.present;
    const current = present.find((mark) => mark.id === markId);
    if (current === undefined) return;
    const nextNote = note.trim() === '' ? undefined : note;
    if (current.note === nextNote) return;
    commitMarks(
      present.map((mark) =>
        mark.id === markId
          ? { ...mark, ...(nextNote === undefined ? { note: undefined } : { note: nextNote }) }
          : mark,
      ),
    );
  };

  const updateSelectedColor = (nextColor: AnnotationColor): void => {
    setColor(nextColor);
    const id = selectedIdRef.current;
    if (id === null) return;
    const present = historyRef.current.present;
    const current = present.find((mark) => mark.id === id);
    if (current === undefined || current.color === nextColor) return;
    commitMarks(present.map((mark) => (mark.id === id ? { ...mark, color: nextColor } : mark)));
  };

  const updateSelectedStroke = (nextWidth: number): void => {
    setStrokeWidth(nextWidth);
    const id = selectedIdRef.current;
    if (id === null) return;
    const present = historyRef.current.present;
    const current = present.find((mark) => mark.id === id);
    if (current === undefined || current.strokeWidth === nextWidth) return;
    commitMarks(present.map((mark) => (mark.id === id ? { ...mark, strokeWidth: nextWidth } : mark)));
  };

  const apply = async (): Promise<void> => {
    const canvas = canvasRef.current;
    if (canvas === null || loadedImage === null || busy || exporting) return;
    setExporting(true);
    setLocalError(null);
    try {
      const exportCanvas = document.createElement('canvas');
      renderCanvas(exportCanvas, loadedImage, historyRef.current.present, imageSize, null);
      const blob = await new Promise<Blob>((resolve, reject) => {
        exportCanvas.toBlob((result) => {
          if (result === null) reject(new Error('Could not export the annotated PNG.'));
          else resolve(result);
        }, 'image/png');
      });
      const snapshot: AnnotationSnapshot<TTarget, TSurface> = {
        surface,
        target,
        image: imageSize,
        marks: historyRef.current.present,
        ...(generalNote.trim() !== '' ? { generalNote: generalNote.trim() } : {}),
      };
      await onApply({ blob, snapshot });
    } catch (applyError) {
      setLocalError(errorMessage(applyError));
    } finally {
      setExporting(false);
    }
  };

  const shownError = localError ?? error ?? null;
  const headerInfo = header(target);
  const noteCount = marks.filter((mark) => (mark.note?.trim() ?? '') !== '').length;
  const dimensions = `${Math.round(imageSize.width)} × ${Math.round(imageSize.height)} px`;
  const selectedColor = selectedMark?.color ?? color;
  const selectedStroke = selectedMark?.strokeWidth ?? strokeWidth;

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
            disabled={history.past.length === 0}
            onClick={undo}
          >
            <ArrowCounterClockwise size={15} aria-hidden="true" />
          </IconButton>
          <IconButton
            label="Redo"
            variant="ghost"
            size="icon-sm"
            disabled={history.future.length === 0}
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
                  variant={tool === spec.id ? 'default' : 'ghost'}
                  size="icon-sm"
                  aria-pressed={tool === spec.id}
                  onClick={() => {
                    setTool(spec.id);
                    setNoteEditorId(null);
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
                    className={cn(canvasClassName, 'block max-w-full rounded-lg shadow-elev-2')}
                    onPointerDown={onPointerDown}
                    onPointerMove={onPointerMove}
                    onPointerUp={finishPointer}
                    onPointerCancel={finishPointer}
                    onDoubleClick={onDoubleClick}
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
                      noteEditorId={noteEditorId}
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

          <aside className="flex max-h-64 shrink-0 flex-col border-t border-border bg-card sm:max-h-none sm:w-72 sm:border-t-0 sm:border-l">
            <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border px-3 py-2">
              <span className="flex items-center gap-1.5 text-ui-xs font-semibold text-foreground">
                <Stack size={14} aria-hidden="true" />
                Design
              </span>
              <Badge variant="secondary" size="sm">
                {marks.length} {marks.length === 1 ? 'layer' : 'layers'}
              </Badge>
            </div>
            <ScrollArea className="min-h-0 flex-1">
              <div className="divide-y divide-border">
                <section className="space-y-2 p-3" aria-label="Selection">
                  <div className="text-ui-2xs font-medium uppercase tracking-wide text-muted-foreground">
                    Selection
                  </div>
                  {selectedMark === null ? (
                    <p className="m-0 flex items-start gap-2 rounded-lg border border-dashed border-border bg-muted/30 p-2 text-ui-xs text-muted-foreground">
                      <Cursor size={14} className="mt-0.5 shrink-0" aria-hidden="true" />
                      Pick a shape on the canvas to edit its note, style, or delete it.
                    </p>
                  ) : (
                    <div className="space-y-2">
                      <div className="flex items-start gap-2 rounded-lg border border-border bg-background/60 p-2">
                        <span
                          className={cn(
                            'mt-1 size-2.5 shrink-0 rounded-full border border-border',
                            colorClass(selectedMark.color),
                          )}
                          aria-hidden="true"
                        />
                        <div className="min-w-0 flex-1 space-y-0.5">
                          <div className="text-ui-xs font-medium text-foreground">
                            {markTypeLabel(selectedMark.type)}
                          </div>
                          <div className="break-words text-ui-2xs text-muted-foreground">
                            {describeAnnotationMark(selectedMark)}
                          </div>
                        </div>
                      </div>
                      {selectedMark.type === 'text' ? (
                        <div className="space-y-1">
                          <div className="text-ui-2xs font-medium text-muted-foreground">Text</div>
                          <Input
                            value={selectedMark.text}
                            aria-label="Annotation text"
                            placeholder="Annotation text"
                            size="xs"
                            onChange={(event) => updateTextMark(selectedMark.id, event.target.value)}
                          />
                        </div>
                      ) : null}
                      <div className="space-y-1">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-ui-2xs font-medium text-muted-foreground">Shape note</span>
                          <Button
                            type="button"
                            variant="ghost"
                            size="2xs"
                            className="h-5 px-1.5"
                            onClick={() => openNoteEditor(selectedMark.id)}
                          >
                            <NotePencil size={12} aria-hidden="true" />
                            {selectedMark.note?.trim() ? 'Edit' : 'Add note'}
                          </Button>
                        </div>
                        <Textarea
                          value={selectedMark.note ?? ''}
                          aria-label="Selected mark note"
                          placeholder="Add a note to this shape…"
                          variant="default"
                          className="min-h-14 resize-none text-ui-xs"
                          rows={3}
                          onChange={(event) => updateMarkNote(selectedMark.id, event.target.value)}
                        />
                      </div>
                      <Button
                        type="button"
                        variant="outline"
                        size="xs"
                        className="w-full justify-center text-destructive hover:bg-destructive-soft"
                        onClick={deleteSelected}
                      >
                        <Trash size={13} aria-hidden="true" />
                        Remove shape
                      </Button>
                    </div>
                  )}
                </section>

                <section className="space-y-2 p-3" aria-label="Style">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-ui-2xs font-medium uppercase tracking-wide text-muted-foreground">
                      Style
                    </span>
                    <span className="text-ui-2xs text-muted-foreground">
                      {selectedMark === null ? 'New shapes' : 'Selected shape'}
                    </span>
                  </div>
                  <fieldset className="m-0 space-y-1 border-0 p-0">
                    <legend className="mb-1 p-0 text-ui-2xs text-muted-foreground">Color</legend>
                    <div className="flex flex-wrap gap-1">
                      {COLOR_SPECS.map((spec) => (
                        <Button
                          key={spec.id}
                          type="button"
                          variant={selectedColor === spec.id ? 'outline' : 'ghost'}
                          size="icon-xs"
                          shape="pill"
                          aria-label={`${spec.label} color`}
                          title={`${spec.label} color`}
                          aria-pressed={selectedColor === spec.id}
                          onClick={() => updateSelectedColor(spec.id)}
                        >
                          <span
                            className={cn('size-3 rounded-full border border-border', spec.className)}
                            aria-hidden="true"
                          />
                        </Button>
                      ))}
                    </div>
                  </fieldset>
                  <fieldset className="m-0 space-y-1 border-0 p-0">
                    <legend className="mb-1 p-0 text-ui-2xs text-muted-foreground">Stroke</legend>
                    <div className="flex flex-wrap gap-1">
                      {STROKE_WIDTHS.map((width) => (
                        <Button
                          key={width}
                          type="button"
                          variant={selectedStroke === width ? 'default' : 'outline'}
                          size="2xs"
                          aria-label={`Stroke width ${width}`}
                          aria-pressed={selectedStroke === width}
                          onClick={() => updateSelectedStroke(width)}
                        >
                          {width}px
                        </Button>
                      ))}
                    </div>
                  </fieldset>
                </section>

                <section className="space-y-2 p-3" aria-label="Layers">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-ui-2xs font-medium uppercase tracking-wide text-muted-foreground">
                      Layers
                    </span>
                    {marks.length > 0 ? (
                      <Button
                        type="button"
                        variant="ghost"
                        size="2xs"
                        className="h-5 px-1.5 text-muted-foreground"
                        onClick={clearMarks}
                      >
                        Clear all
                      </Button>
                    ) : null}
                  </div>
                  {marks.length === 0 ? (
                    <p className="m-0 rounded-lg border border-dashed border-border bg-muted/30 p-2 text-ui-xs text-muted-foreground">
                      No shapes yet. Choose a tool and draw on the screenshot.
                    </p>
                  ) : (
                    <ul className="m-0 flex list-none flex-col gap-0.5">
                      {[...marks].reverse().map((mark) => {
                        const active = mark.id === selectedMark?.id;
                        return (
                          <li
                            key={mark.id}
                            className={cn(
                              'flex items-center gap-0.5 rounded-md border border-transparent pr-0.5',
                              active && 'border-border bg-muted/60',
                            )}
                          >
                            <Button
                              type="button"
                              variant="ghost"
                              size="xs"
                              className="min-w-0 flex-1 justify-start gap-1.5 px-1.5 text-left"
                              aria-pressed={active}
                              onClick={() => selectMark(mark.id)}
                            >
                              <span
                                className={cn(
                                  'size-2 shrink-0 rounded-full border border-border',
                                  colorClass(mark.color),
                                )}
                                aria-hidden="true"
                              />
                              <span className="truncate">{describeAnnotationMark(mark)}</span>
                              {(mark.note?.trim() ?? '') !== '' ? (
                                <Note
                                  size={11}
                                  className="ml-auto shrink-0 text-primary"
                                  aria-hidden="true"
                                />
                              ) : null}
                            </Button>
                            <IconButton
                              label={`Remove ${markTypeLabel(mark.type)} layer`}
                              variant="ghost"
                              size="icon-xs"
                              onClick={() => deleteMark(mark.id)}
                            >
                              <Trash size={12} aria-hidden="true" />
                            </IconButton>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </section>

                <section className="space-y-1.5 p-3" aria-label="Canvas note">
                  <div className="text-ui-2xs font-medium uppercase tracking-wide text-muted-foreground">
                    Canvas note
                  </div>
                  <Textarea
                    value={generalNote}
                    aria-label="Overall annotation note"
                    placeholder="Describe what needs fixing in this screenshot…"
                    variant="default"
                    className="min-h-16 resize-none text-ui-xs"
                    rows={3}
                    onChange={(event) => setGeneralNote(event.target.value)}
                  />
                </section>
              </div>
            </ScrollArea>
          </aside>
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
            onClick={() => void apply()}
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
