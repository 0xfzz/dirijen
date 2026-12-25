/**
 * Design sidebar for the annotation editor: selection inspector, style
 * pickers, layer list, and the overall canvas note.
 */

import { Badge, Button, IconButton, Input, ScrollArea, Textarea } from '@dirijen/web-sdk/ui';
import { cn } from '@dirijen/web-sdk/ui/utils';
import { Cursor, Note, NotePencil, Stack, Trash } from '@phosphor-icons/react';
import { COLOR_SPECS, colorClass, markTypeLabel, STROKE_WIDTHS } from './editor-helpers.ts';
import { markText } from './mark-kinds.ts';
import { type AnnotationColor, type AnnotationMark, describeAnnotationMark } from './types.ts';

export interface AnnotationDesignPanelModel {
  readonly marks: readonly AnnotationMark[];
  readonly selectedMark: AnnotationMark | null;
  readonly selectedColor: AnnotationColor;
  readonly selectedStroke: number;
  readonly generalNote: string;
}

export interface AnnotationDesignPanelActions {
  readonly onGeneralNoteChange: (note: string) => void;
  readonly onUpdateTextMark: (markId: string, text: string) => void;
  readonly onUpdateMarkNote: (markId: string, note: string) => void;
  readonly onUpdateSelectedColor: (color: AnnotationColor) => void;
  readonly onUpdateSelectedStroke: (width: number) => void;
  readonly onDeleteSelected: () => void;
  readonly onOpenNoteEditor: (markId: string) => void;
  readonly onClearMarks: () => void;
  readonly onSelectMark: (markId: string) => void;
  readonly onDeleteMark: (markId: string) => void;
}

export interface AnnotationDesignPanelProps {
  readonly panel: AnnotationDesignPanelModel;
  readonly actions: AnnotationDesignPanelActions;
}

export function AnnotationDesignPanel({ panel, actions }: AnnotationDesignPanelProps) {
  const { marks, selectedMark, selectedColor, selectedStroke, generalNote } = panel;
  const {
    onGeneralNoteChange,
    onUpdateTextMark,
    onUpdateMarkNote,
    onUpdateSelectedColor,
    onUpdateSelectedStroke,
    onDeleteSelected,
    onOpenNoteEditor,
    onClearMarks,
    onSelectMark,
    onDeleteMark,
  } = actions;
  const selectedText = selectedMark === null ? undefined : markText(selectedMark);
  return (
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
            <div className="type-overline text-muted-foreground">Selection</div>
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
                    <div className="break-words text-ui-xs text-muted-foreground">
                      {describeAnnotationMark(selectedMark)}
                    </div>
                  </div>
                </div>
                {selectedMark !== null && selectedText !== undefined ? (
                  <div className="space-y-1">
                    <div className="text-ui-xs font-medium text-muted-foreground">Text</div>
                    <Input
                      value={selectedText}
                      aria-label="Annotation text"
                      placeholder="Annotation text"
                      size="xs"
                      onChange={(event) => onUpdateTextMark(selectedMark.id, event.target.value)}
                    />
                  </div>
                ) : null}
                <div className="space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-ui-xs font-medium text-muted-foreground">Shape note</span>
                    <Button
                      type="button"
                      variant="ghost"
                      size="2xs"
                      className="h-5 px-1.5"
                      onClick={() => onOpenNoteEditor(selectedMark.id)}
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
                    onChange={(event) => onUpdateMarkNote(selectedMark.id, event.target.value)}
                  />
                </div>
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  className="w-full justify-center text-destructive hover:bg-destructive-soft"
                  onClick={onDeleteSelected}
                >
                  <Trash size={13} aria-hidden="true" />
                  Remove shape
                </Button>
              </div>
            )}
          </section>

          <section className="space-y-2 p-3" aria-label="Style">
            <div className="flex items-center justify-between gap-2">
              <span className="type-overline text-muted-foreground">Style</span>
              <span className="text-ui-xs text-muted-foreground">
                {selectedMark === null ? 'New shapes' : 'Selected shape'}
              </span>
            </div>
            <fieldset className="m-0 space-y-1 border-0 p-0">
              <legend className="mb-1 p-0 text-ui-xs text-muted-foreground">Color</legend>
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
                    onClick={() => onUpdateSelectedColor(spec.id)}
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
              <legend className="mb-1 p-0 text-ui-xs text-muted-foreground">Stroke</legend>
              <div className="flex flex-wrap gap-1">
                {STROKE_WIDTHS.map((width) => (
                  <Button
                    key={width}
                    type="button"
                    variant={selectedStroke === width ? 'default' : 'outline'}
                    size="2xs"
                    aria-label={`Stroke width ${width}`}
                    aria-pressed={selectedStroke === width}
                    onClick={() => onUpdateSelectedStroke(width)}
                  >
                    {width}px
                  </Button>
                ))}
              </div>
            </fieldset>
          </section>

          <section className="space-y-2 p-3" aria-label="Layers">
            <div className="flex items-center justify-between gap-2">
              <span className="type-overline text-muted-foreground">Layers</span>
              {marks.length > 0 ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="2xs"
                  className="h-5 px-1.5 text-muted-foreground"
                  onClick={onClearMarks}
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
                        onClick={() => onSelectMark(mark.id)}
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
                          <Note size={11} className="ml-auto shrink-0 text-primary" aria-hidden="true" />
                        ) : null}
                      </Button>
                      <IconButton
                        label={`Remove ${markTypeLabel(mark.type)} layer`}
                        variant="ghost"
                        size="icon-xs"
                        onClick={() => onDeleteMark(mark.id)}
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
            <div className="type-overline text-muted-foreground">Canvas note</div>
            <Textarea
              value={generalNote}
              aria-label="Overall annotation note"
              placeholder="Describe what needs fixing in this screenshot…"
              variant="default"
              className="min-h-16 resize-none text-ui-xs"
              rows={3}
              onChange={(event) => onGeneralNoteChange(event.target.value)}
            />
          </section>
        </div>
      </ScrollArea>
    </aside>
  );
}
