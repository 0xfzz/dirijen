/**
 * Compact floating bottom markup pill for the annotation studio: 5 primary tools
 * (`Pin`, `Arrow`, `Box`, `Draw`, `Select`), one color/stroke popover dot, and
 * the `Notes (N)` drawer toggle.
 */
import { Button, IconButton, Popover, PopoverContent, PopoverTrigger } from '@dirijen/web-sdk/ui';
import { cn } from '@dirijen/web-sdk/ui/utils';
import { ChatText } from '@phosphor-icons/react';
import { COLOR_SPECS, colorClass, STROKE_WIDTHS, TOOL_SPECS, type ToolId } from './editor-helpers.ts';
import type { AnnotationColor } from './types.ts';

export interface AnnotationToolbarProps {
  readonly tool: ToolId;
  readonly selectedColor: AnnotationColor;
  readonly selectedStroke: number;
  readonly notesCount: number;
  readonly notesOpen: boolean;
  readonly onSelectTool: (tool: ToolId) => void;
  readonly onSelectColor: (color: AnnotationColor) => void;
  readonly onSelectStroke: (width: number) => void;
  readonly onToggleNotes: () => void;
}

export function AnnotationToolbar({
  tool,
  selectedColor,
  selectedStroke,
  notesCount,
  notesOpen,
  onSelectTool,
  onSelectColor,
  onSelectStroke,
  onToggleNotes,
}: AnnotationToolbarProps) {
  return (
    <div
      role="toolbar"
      aria-label="Annotation tools"
      data-slot="annotation-toolbar"
      className="flex items-center gap-1 rounded-2xl border border-border bg-card px-2 py-1.5 shadow-elev-3"
    >
      <div className="flex items-center gap-0.5">
        {TOOL_SPECS.map((spec) => {
          const ToolIcon = spec.icon;
          const active = tool === spec.id;
          return (
            <Button
              key={spec.id}
              type="button"
              variant={active ? 'selected' : 'ghost'}
              size="sm"
              aria-label={`${spec.label} (${spec.shortcut})`}
              title={`${spec.label} (${spec.shortcut})`}
              aria-pressed={active}
              onClick={() => onSelectTool(spec.id)}
              className={cn(
                'h-9 gap-1.5 px-2.5 sm:h-8',
                active ? 'text-foreground' : 'text-muted-foreground',
              )}
            >
              <ToolIcon size={16} aria-hidden="true" />
              <span className="hidden sm:inline">{spec.label.split(' ')[0]}</span>
            </Button>
          );
        })}
      </div>

      <span className="mx-0.5 h-5 w-px shrink-0 bg-border-subtle" aria-hidden="true" />

      <Popover>
        <PopoverTrigger asChild>
          <IconButton
            label="Color and stroke width"
            variant="ghost"
            size="icon-sm"
            className="size-9 shrink-0 sm:size-8"
          >
            <span
              className={cn(
                'size-4 rounded-full border border-border shadow-elev-1',
                colorClass(selectedColor),
              )}
              aria-hidden="true"
            />
          </IconButton>
        </PopoverTrigger>
        <PopoverContent side="top" align="end" sideOffset={10} className="flex w-auto flex-col gap-3 p-3">
          <fieldset className="m-0 flex items-center gap-1.5 border-0 p-0">
            <legend className="mb-1.5 type-caption font-medium text-muted-foreground">Color</legend>
            {COLOR_SPECS.map((spec) => {
              const active = selectedColor === spec.id;
              return (
                <Button
                  key={spec.id}
                  type="button"
                  variant={active ? 'outline' : 'ghost'}
                  size="icon-xs"
                  shape="pill"
                  aria-label={`${spec.label} color`}
                  title={`${spec.label} color`}
                  aria-pressed={active}
                  className={cn(active && 'border-foreground/60 bg-accent')}
                  onClick={() => onSelectColor(spec.id)}
                >
                  <span
                    className={cn('size-3.5 rounded-full border border-border', spec.className)}
                    aria-hidden="true"
                  />
                </Button>
              );
            })}
          </fieldset>
          <fieldset className="m-0 flex items-center gap-1 border-0 border-t border-border-subtle p-0 pt-2.5">
            <legend className="sr-only">Stroke width</legend>
            <span className="mr-1 type-caption text-muted-foreground">Size</span>
            {STROKE_WIDTHS.map((width) => {
              const active = selectedStroke === width;
              return (
                <Button
                  key={width}
                  type="button"
                  variant={active ? 'selected' : 'ghost'}
                  size="xs"
                  aria-label={`Stroke width ${width}px`}
                  aria-pressed={active}
                  className={cn('h-7 px-2 tabular-nums', active ? '' : 'text-muted-foreground')}
                  onClick={() => onSelectStroke(width)}
                >
                  {width}px
                </Button>
              );
            })}
          </fieldset>
        </PopoverContent>
      </Popover>

      <span className="mx-0.5 h-5 w-px shrink-0 bg-border-subtle" aria-hidden="true" />

      <Button
        type="button"
        variant={notesOpen ? 'selected' : 'ghost'}
        size="sm"
        aria-label={notesCount > 0 ? `Notes (${notesCount})` : 'Notes'}
        aria-pressed={notesOpen}
        onClick={onToggleNotes}
        className={cn('h-9 gap-1.5 px-2.5 sm:h-8', notesOpen ? 'text-foreground' : 'text-muted-foreground')}
      >
        <ChatText size={16} aria-hidden="true" />
        <span className="hidden sm:inline">Notes</span>
        {notesCount > 0 ? (
          <span className="tabular-nums type-caption font-medium text-foreground">{notesCount}</span>
        ) : null}
      </Button>
    </div>
  );
}
