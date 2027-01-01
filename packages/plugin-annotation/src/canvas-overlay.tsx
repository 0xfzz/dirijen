/**
 * Clean canvas overlay for the annotation studio: crisp selection outline
 * (no fake resize handles), accessible pin/note triggers, and one unified
 * inline note popover anchored to the active mark (or a compact bottom bar on
 * narrow phone viewports).
 */
import { clamp } from '@dirijen/web-sdk';
import { Button, IconButton, Input, Textarea } from '@dirijen/web-sdk/ui';
import { cn } from '@dirijen/web-sdk/ui/utils';
import { Note, NotePencil, Trash, X } from '@phosphor-icons/react';
import type { CSSProperties } from 'react';
import { colorClass, markTypeLabel, pinNumberMap } from './editor-helpers.ts';
import { annotationMarkBounds } from './geometry.ts';
import { markText } from './mark-kinds.ts';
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
  readonly onAttach?: (() => void) | undefined;
  readonly onDeleteMark: (markId: string) => void;
  readonly onUpdateNote: (markId: string, note: string) => void;
  readonly onUpdateTextMark?: ((markId: string, text: string) => void) | undefined;
}

interface DisplayRect {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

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

function notePopoverStyle(rect: DisplayRect, display: AnnotationDisplaySize): CSSProperties {
  const width = Math.max(220, Math.min(280, display.width - 16));
  const estimatedHeight = 160;
  const preferRight = rect.left + rect.width + 12 + width <= display.width - 8;
  const left = preferRight
    ? rect.left + rect.width + 12
    : clamp(rect.left - width - 12, 8, Math.max(8, display.width - width - 8));
  const below = rect.top + rect.height + 10;
  const above = rect.top - estimatedHeight - 10;
  const top = preferRight
    ? clamp(rect.top - 8, 8, Math.max(8, display.height - estimatedHeight - 8))
    : below + estimatedHeight <= display.height - 8
      ? below
      : clamp(above, 8, Math.max(8, display.height - estimatedHeight - 8));
  return { left, top, width };
}

function InlineNoteCard({
  mark,
  pinNumber,
  className,
  style,
  onClose,
  onAttach,
  onDelete,
  onUpdateNote,
  onUpdateTextMark,
}: {
  readonly mark: AnnotationMark;
  readonly pinNumber?: number | undefined;
  readonly className?: string | undefined;
  readonly style?: CSSProperties | undefined;
  readonly onClose: () => void;
  readonly onAttach?: (() => void) | undefined;
  readonly onDelete: () => void;
  readonly onUpdateNote: (note: string) => void;
  readonly onUpdateTextMark?: ((text: string) => void) | undefined;
}) {
  const textValue = markText(mark);
  const title = pinNumber !== undefined ? `Pin ${pinNumber}` : markTypeLabel(mark.type);
  return (
    <div
      className={cn(
        'pointer-events-auto flex flex-col gap-2 rounded-xl border border-border bg-popover p-3 text-popover-foreground shadow-elev-3',
        className,
      )}
      style={style}
      data-slot="annotation-note-bubble"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          {pinNumber !== undefined ? (
            <span
              className={cn(
                'flex size-5 shrink-0 items-center justify-center rounded-full type-caption font-semibold tabular-nums text-primary-foreground',
                colorClass(mark.color),
              )}
              aria-hidden="true"
            >
              {pinNumber}
            </span>
          ) : (
            <span
              className={cn('size-2.5 shrink-0 rounded-full border border-border', colorClass(mark.color))}
              aria-hidden="true"
            />
          )}
          <span className="truncate type-label text-foreground">{title}</span>
        </div>
        <div className="flex shrink-0 items-center gap-0.5">
          <IconButton
            label="Remove mark"
            variant="ghost"
            size="icon-xs"
            className="text-muted-foreground hover:text-destructive"
            onClick={onDelete}
          >
            <Trash size={13} aria-hidden="true" />
          </IconButton>
          <IconButton label="Close note" variant="ghost" size="icon-xs" onClick={onClose}>
            <X size={13} aria-hidden="true" />
          </IconButton>
        </div>
      </div>

      {textValue !== undefined && onUpdateTextMark !== undefined ? (
        <Input
          value={textValue}
          aria-label="Text label"
          placeholder="Label text…"
          size="xs"
          onChange={(event) => onUpdateTextMark(event.target.value)}
        />
      ) : null}

      <Textarea
        key={mark.id}
        autoFocus
        value={mark.note ?? ''}
        aria-label={pinNumber !== undefined ? `Note for pin ${pinNumber}` : 'Mark note'}
        placeholder="What should change here?"
        variant="default"
        className="min-h-14 resize-none type-body"
        rows={2}
        onChange={(event) => onUpdateNote(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            onClose();
            return;
          }
          if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
            event.preventDefault();
            event.stopPropagation();
            onAttach?.();
            return;
          }
          if (event.key === 'Enter' && !event.shiftKey) {
            event.preventDefault();
            event.stopPropagation();
            onClose();
          }
        }}
      />

      <div className="flex items-center justify-between gap-2">
        <span className="type-caption text-muted-foreground">Enter saves · Ctrl+Enter attaches</span>
        <Button type="button" size="2xs" onClick={onClose}>
          Done
        </Button>
      </div>
    </div>
  );
}

export function AnnotationCanvasOverlay({
  imageSize,
  display,
  marks,
  selectedMark,
  noteEditorId,
  onOpenNote,
  onCloseNote,
  onAttach,
  onDeleteMark,
  onUpdateNote,
  onUpdateTextMark,
}: AnnotationCanvasOverlayProps) {
  if (display.width <= 0 || display.height <= 0) return null;

  const pinNumbers = pinNumberMap(marks);
  const selectedRect = selectedMark === null ? null : markDisplayRect(selectedMark, imageSize, display);
  const selection =
    selectedRect === null || selectedMark?.type === 'pin' ? null : expandSelection(selectedRect, display);
  const noteOpen = selectedMark !== null && noteEditorId === selectedMark.id && selectedRect !== null;
  const selectedPinNumber = selectedMark === null ? undefined : pinNumbers.get(selectedMark.id);
  const narrowCanvas = display.width < 460;

  return (
    <div className="pointer-events-none absolute inset-0 z-10" aria-hidden={false}>
      {marks.map((mark) => {
        if (mark.type === 'pin') {
          const pinIndex = pinNumbers.get(mark.id) ?? 1;
          const rect = markDisplayRect(mark, imageSize, display);
          return (
            <button
              key={`pin-hit-${mark.id}`}
              type="button"
              className="pointer-events-auto absolute z-10 -translate-x-1/2 -translate-y-1/2 rounded-full bg-transparent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              style={{
                left: rect.left + rect.width / 2,
                top: rect.top + rect.height / 2,
                width: Math.max(24, rect.width + 6),
                height: Math.max(24, rect.height + 6),
              }}
              aria-label={`Pin ${pinIndex}${mark.note?.trim() ? `: ${mark.note.trim()}` : ' — add note'}`}
              title={mark.note?.trim() || `Pin ${pinIndex}`}
              onClick={() => onOpenNote(mark.id)}
            />
          );
        }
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
        />
      ) : null}

      {selectedMark !== null && selection !== null && !noteOpen ? (
        <div
          className="pointer-events-auto absolute z-20 flex items-center gap-0.5 rounded-lg border border-border bg-popover p-1 shadow-elev-2"
          style={actionPillStyle(selection, display)}
          data-slot="annotation-selection-actions"
        >
          <IconButton
            label={selectedMark.note?.trim() ? 'Edit note' : 'Add note'}
            variant="ghost"
            size="icon-xs"
            onClick={() => onOpenNote(selectedMark.id)}
          >
            <NotePencil size={13} aria-hidden="true" />
          </IconButton>
          <IconButton
            label="Remove mark"
            variant="ghost"
            size="icon-xs"
            className="text-destructive hover:bg-destructive-soft hover:text-destructive"
            onClick={() => onDeleteMark(selectedMark.id)}
          >
            <Trash size={13} aria-hidden="true" />
          </IconButton>
        </div>
      ) : null}

      {noteOpen && selectedMark !== null && selectedRect !== null && !narrowCanvas ? (
        <InlineNoteCard
          mark={selectedMark}
          pinNumber={selectedPinNumber}
          className="absolute z-30"
          style={notePopoverStyle(selectedRect, display)}
          onClose={onCloseNote}
          onAttach={onAttach}
          onDelete={() => onDeleteMark(selectedMark.id)}
          onUpdateNote={(note) => onUpdateNote(selectedMark.id, note)}
          onUpdateTextMark={
            onUpdateTextMark === undefined ? undefined : (text) => onUpdateTextMark(selectedMark.id, text)
          }
        />
      ) : null}

      {noteOpen && selectedMark !== null && narrowCanvas ? (
        <InlineNoteCard
          mark={selectedMark}
          pinNumber={selectedPinNumber}
          className="fixed inset-x-3 bottom-20 z-30"
          onClose={onCloseNote}
          onAttach={onAttach}
          onDelete={() => onDeleteMark(selectedMark.id)}
          onUpdateNote={(note) => onUpdateNote(selectedMark.id, note)}
          onUpdateTextMark={
            onUpdateTextMark === undefined ? undefined : (text) => onUpdateTextMark(selectedMark.id, text)
          }
        />
      ) : null}
    </div>
  );
}
