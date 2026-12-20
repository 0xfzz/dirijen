/**
 * Figma-style canvas chrome for the shared annotation editor: selection frame,
 * shape actions, note pins, and the note bubble anchored directly to a shape.
 */
import { clamp } from '@dirijen/web-sdk';
import { Button, IconButton, Textarea } from '@dirijen/web-sdk/ui';
import { cn } from '@dirijen/web-sdk/ui/utils';
import { Note, NotePencil, Trash, X } from '@phosphor-icons/react';
import type { CSSProperties } from 'react';
import { annotationMarkBounds } from './geometry.ts';
import { type AnnotationMark, type AnnotationSize, describeAnnotationMark } from './types.ts';

export interface AnnotationDisplaySize {
  readonly width: number;
  readonly height: number;
}

export interface AnnotationCanvasOverlayProps {
  readonly imageSize: AnnotationSize;
  readonly display: AnnotationDisplaySize;
  readonly marks: readonly AnnotationMark[];
  readonly selectedMark: AnnotationMark | null;
  readonly noteEditorId: string | null;
  readonly onOpenNote: (markId: string) => void;
  readonly onCloseNote: () => void;
  readonly onDeleteMark: (markId: string) => void;
  readonly onUpdateNote: (markId: string, note: string) => void;
}

interface DisplayRect {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

const SELECTION_HANDLES = [
  'left-0 top-0 -translate-x-1/2 -translate-y-1/2',
  'left-1/2 top-0 -translate-x-1/2 -translate-y-1/2',
  'left-full top-0 -translate-x-1/2 -translate-y-1/2',
  'left-full top-1/2 -translate-x-1/2 -translate-y-1/2',
  'left-full top-full -translate-x-1/2 -translate-y-1/2',
  'left-1/2 top-full -translate-x-1/2 -translate-y-1/2',
  'left-0 top-full -translate-x-1/2 -translate-y-1/2',
  'left-0 top-1/2 -translate-x-1/2 -translate-y-1/2',
] as const;

function markDisplayRect(
  mark: AnnotationMark,
  imageSize: AnnotationSize,
  display: AnnotationDisplaySize,
): DisplayRect {
  const bounds = annotationMarkBounds(mark);
  const scaleX = display.width / Math.max(1, imageSize.width);
  const scaleY = display.height / Math.max(1, imageSize.height);
  return {
    left: bounds.x * scaleX,
    top: bounds.y * scaleY,
    width: bounds.width * scaleX,
    height: bounds.height * scaleY,
  };
}

function expandSelection(rect: DisplayRect, display: AnnotationDisplaySize): DisplayRect {
  const pad = 6;
  const left = clamp(rect.left - pad, 0, display.width);
  const top = clamp(rect.top - pad, 0, display.height);
  const right = clamp(rect.left + rect.width + pad, 0, display.width);
  const bottom = clamp(rect.top + rect.height + pad, 0, display.height);
  const width = Math.max(12, right - left);
  const height = Math.max(12, bottom - top);
  return {
    left: Math.min(left, Math.max(0, display.width - width)),
    top: Math.min(top, Math.max(0, display.height - height)),
    width,
    height,
  };
}

function actionPillStyle(frame: DisplayRect, display: AnnotationDisplaySize): CSSProperties {
  const width = 70;
  const height = 32;
  const left = clamp(frame.left + frame.width - width, 4, Math.max(4, display.width - width - 4));
  const above = frame.top - height - 6;
  const below = frame.top + frame.height + 8;
  const top = above >= 4 ? above : clamp(below, 4, Math.max(4, display.height - height - 4));
  return { left, top };
}

function noteBubbleStyle(rect: DisplayRect, display: AnnotationDisplaySize): CSSProperties {
  const width = Math.max(140, Math.min(280, display.width - 16));
  const left = clamp(rect.left, 8, Math.max(8, display.width - width - 8));
  const below = rect.top + rect.height + 8;
  const above = rect.top - 196;
  const top = below + 180 <= display.height ? below : clamp(above, 8, Math.max(8, display.height - 196));
  return {
    left,
    top,
    width,
    maxHeight: Math.max(120, display.height - 16),
  };
}

export function AnnotationCanvasOverlay({
  imageSize,
  display,
  marks,
  selectedMark,
  noteEditorId,
  onOpenNote,
  onCloseNote,
  onDeleteMark,
  onUpdateNote,
}: AnnotationCanvasOverlayProps) {
  if (display.width <= 0 || display.height <= 0) return null;

  const selectedRect = selectedMark === null ? null : markDisplayRect(selectedMark, imageSize, display);
  const selection = selectedRect === null ? null : expandSelection(selectedRect, display);
  const noteOpen = selectedMark !== null && noteEditorId === selectedMark.id && selectedRect !== null;

  return (
    <div className="pointer-events-none absolute inset-0 z-10" aria-hidden={false}>
      {marks.map((mark) => {
        const note = mark.note?.trim() ?? '';
        if (note === '') return null;
        const rect = markDisplayRect(mark, imageSize, display);
        const left = clamp(rect.left + rect.width, 4, Math.max(4, display.width - 4));
        const top = clamp(rect.top, 4, Math.max(4, display.height - 4));
        return (
          <Button
            key={`note-pin-${mark.id}`}
            type="button"
            variant={mark.id === selectedMark?.id ? 'default' : 'outline'}
            size="icon-xs"
            shape="pill"
            className="pointer-events-auto absolute z-10 -translate-x-1/2 -translate-y-1/2 shadow-elev-2"
            style={{ left, top }}
            aria-label={`Open note on ${describeAnnotationMark(mark)}`}
            title={note}
            onClick={() => onOpenNote(mark.id)}
          >
            <Note size={12} aria-hidden="true" />
          </Button>
        );
      })}

      {selection !== null ? (
        <div
          className="pointer-events-none absolute z-10 rounded-md border border-primary"
          style={{
            left: selection.left,
            top: selection.top,
            width: selection.width,
            height: selection.height,
          }}
          data-slot="annotation-selection"
        >
          {SELECTION_HANDLES.map((position) => (
            <span
              key={position}
              className={cn(
                'absolute size-2 rounded-[2px] border border-primary bg-background shadow-elev-1',
                position,
              )}
              aria-hidden="true"
            />
          ))}
        </div>
      ) : null}

      {selectedMark !== null && selection !== null ? (
        <div
          className="pointer-events-auto absolute z-20 flex items-center gap-0.5 rounded-lg border border-border bg-popover p-1 shadow-elev-2"
          style={actionPillStyle(selection, display)}
          data-slot="annotation-selection-actions"
        >
          <IconButton
            label={selectedMark.note?.trim() ? 'Edit shape note' : 'Add note to shape'}
            variant="ghost"
            size="icon-xs"
            onClick={() => onOpenNote(selectedMark.id)}
          >
            <NotePencil size={13} aria-hidden="true" />
          </IconButton>
          <IconButton
            label="Remove shape"
            variant="ghost"
            size="icon-xs"
            className="text-destructive hover:bg-destructive/10 hover:text-destructive"
            onClick={() => onDeleteMark(selectedMark.id)}
          >
            <Trash size={13} aria-hidden="true" />
          </IconButton>
        </div>
      ) : null}

      {noteOpen && selectedMark !== null && selectedRect !== null ? (
        <div
          className="pointer-events-auto absolute z-30 flex flex-col gap-1.5 overflow-auto rounded-xl border border-border bg-popover p-2.5 text-popover-foreground shadow-elev-3"
          style={noteBubbleStyle(selectedRect, display)}
          data-slot="annotation-note-bubble"
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-1.5 text-ui-xs font-medium text-foreground">
              <span className="flex size-5 shrink-0 items-center justify-center rounded-md bg-primary/10 text-primary">
                <NotePencil size={12} aria-hidden="true" />
              </span>
              <span className="truncate">Shape note</span>
            </div>
            <IconButton label="Close note editor" variant="ghost" size="icon-xs" onClick={onCloseNote}>
              <X size={12} aria-hidden="true" />
            </IconButton>
          </div>
          <Textarea
            key={selectedMark.id}
            autoFocus
            value={selectedMark.note ?? ''}
            aria-label="Shape note"
            placeholder="Add a note directly on this shape…"
            variant="default"
            className="min-h-16 resize-none text-ui-xs"
            rows={3}
            onChange={(event) => onUpdateNote(selectedMark.id, event.target.value)}
            onKeyDown={(event) => {
              if (event.key !== 'Escape') return;
              event.preventDefault();
              event.stopPropagation();
              onCloseNote();
            }}
          />
          <div className="flex items-center justify-between gap-2 text-ui-2xs text-muted-foreground">
            <span>Saved with this shape</span>
            <span>{selectedMark.note?.trim() ? 'Note attached' : 'Optional'}</span>
          </div>
        </div>
      ) : null}
    </div>
  );
}
