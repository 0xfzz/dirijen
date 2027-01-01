/**
 * Closed-by-default summary drawer for the annotation studio: shows numbered
 * pins and feedback marks in one list plus the single optional general note.
 * Per-mark note editing lives inline on the canvas (single source of truth).
 */
import { Button, IconButton, Textarea } from '@dirijen/web-sdk/ui';
import { cn } from '@dirijen/web-sdk/ui/utils';
import { Trash, X } from '@phosphor-icons/react';
import { colorClass, markTypeLabel, pinNumberMap } from './editor-helpers.ts';
import { type AnnotationMark, describeAnnotationMark } from './types.ts';

export interface AnnotationNotesPanelProps {
  readonly marks: readonly AnnotationMark[];
  readonly selectedMark: AnnotationMark | null;
  readonly generalNote: string;
  readonly onGeneralNoteChange: (note: string) => void;
  readonly onSelectMark: (markId: string) => void;
  readonly onDeleteMark: (markId: string) => void;
  readonly onClearMarks: () => void;
  readonly onClose: () => void;
}

export function AnnotationNotesPanel({
  marks,
  selectedMark,
  generalNote,
  onGeneralNoteChange,
  onSelectMark,
  onDeleteMark,
  onClearMarks,
  onClose,
}: AnnotationNotesPanelProps) {
  const pinNumbers = pinNumberMap(marks);

  return (
    <aside
      aria-label="Annotation notes"
      data-slot="annotation-notes-drawer"
      className={cn(
        'absolute inset-y-0 right-0 z-30 flex w-72 max-w-full shrink-0 flex-col border-l border-border-subtle bg-card shadow-elev-2',
        'sm:static sm:z-auto sm:shadow-none',
      )}
    >
      <div className="flex h-11 shrink-0 items-center justify-between gap-2 border-b border-border-subtle px-4">
        <span className="type-label text-foreground">
          {marks.length === 0 ? 'Notes' : `Notes (${marks.length})`}
        </span>
        <div className="flex items-center gap-1">
          {marks.length > 0 ? (
            <Button
              type="button"
              variant="ghost"
              size="2xs"
              className="text-muted-foreground"
              onClick={onClearMarks}
            >
              Clear all
            </Button>
          ) : null}
          <IconButton label="Close notes" variant="ghost" size="icon-xs" onClick={onClose}>
            <X size={13} aria-hidden="true" />
          </IconButton>
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-3">
        {marks.length === 0 ? (
          <p className="m-0 py-6 text-center type-caption text-muted-foreground">
            Click anywhere on the screenshot to drop a numbered pin and add a note.
          </p>
        ) : (
          <ul className="m-0 flex list-none flex-col gap-1 p-0">
            {marks.map((mark) => {
              const pinIndex = pinNumbers.get(mark.id);
              const active = mark.id === selectedMark?.id;
              const noteText = mark.note?.trim() ?? '';
              const label = noteText !== '' ? noteText : describeAnnotationMark(mark);
              return (
                <li
                  key={mark.id}
                  className={cn(
                    'flex items-start gap-1 rounded-lg border border-transparent p-1 transition-colors',
                    active && 'border-border-subtle bg-surface-subtle',
                  )}
                >
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="h-auto min-w-0 flex-1 items-start justify-start gap-2.5 px-2 py-1.5 text-left"
                    aria-pressed={active}
                    onClick={() => onSelectMark(mark.id)}
                  >
                    {pinIndex !== undefined ? (
                      <span
                        className={cn(
                          'mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full type-caption font-semibold tabular-nums text-primary-foreground',
                          colorClass(mark.color),
                        )}
                        aria-hidden="true"
                      >
                        {pinIndex}
                      </span>
                    ) : (
                      <span
                        className={cn(
                          'mt-1.5 size-2.5 shrink-0 rounded-full border border-border',
                          colorClass(mark.color),
                        )}
                        aria-hidden="true"
                      />
                    )}
                    <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                      <span
                        className={cn(
                          'line-clamp-2 break-words whitespace-normal type-caption',
                          noteText !== '' ? 'text-foreground' : 'text-muted-foreground',
                        )}
                      >
                        {label}
                      </span>
                      {pinIndex === undefined ? (
                        <span className="type-caption text-muted-foreground">{markTypeLabel(mark.type)}</span>
                      ) : null}
                    </span>
                  </Button>
                  <IconButton
                    label={`Remove ${pinIndex !== undefined ? `pin ${pinIndex}` : markTypeLabel(mark.type)}`}
                    variant="ghost"
                    size="icon-xs"
                    className="mt-1 shrink-0 text-muted-foreground hover:text-destructive"
                    onClick={() => onDeleteMark(mark.id)}
                  >
                    <Trash size={12} aria-hidden="true" />
                  </IconButton>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      <div className="shrink-0 space-y-1.5 border-t border-border-subtle p-3">
        <span className="block type-caption font-medium text-muted-foreground">General note</span>
        <Textarea
          value={generalNote}
          aria-label="Overall annotation note"
          placeholder="Optional note for the whole screenshot…"
          variant="default"
          className="min-h-16 resize-none type-caption"
          rows={2}
          onChange={(event) => onGeneralNoteChange(event.target.value)}
        />
      </div>
    </aside>
  );
}
