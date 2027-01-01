import { findReferenceTokenIndex, type PromptReference } from '@dirijen/web-sdk';
import { defineSurface } from '@dirijen/web-sdk/ui';
import { cn } from '@dirijen/web-sdk/ui/utils';
import { DotsSixVertical } from '@phosphor-icons/react';
import { type DragEvent, useState } from 'react';
import { hasDraggedReferenceType, REFERENCE_DRAG_MIME, readDraggedReferenceId } from '../drag-mime.ts';
import { referenceChipVariants } from '../reference-chip.ts';
import { ReferenceChipView } from '../reference-chip-view.tsx';
import { referenceDisplayText, usePromptReferencePresentations } from '../reference-presentations.tsx';

export const ComposerReferencesBar = defineSurface('composer.referencesBar', ComposerReferencesBarView);

function ComposerReferencesBarView({
  references,
  cwd,
  promptText = '',
  onRemove,
  onUpdateReference,
  onReorder,
  onMoveStep,
  onPlaceInText,
  onRemoveFromText,
}: {
  references: readonly PromptReference[];
  cwd?: string | undefined;
  promptText?: string | undefined;
  onRemove: (id: string) => void;
  onUpdateReference?:
    | ((id: string, updater: (reference: PromptReference) => PromptReference) => void)
    | undefined;
  onReorder?: ((draggedId: string, targetId: string, placement: 'before' | 'after') => void) | undefined;
  onMoveStep?: ((id: string, delta: -1 | 1) => void) | undefined;
  onPlaceInText?: ((id: string) => void) | undefined;
  onRemoveFromText?: ((id: string) => void) | undefined;
}) {
  const [draggedId, setDraggedId] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<{ id: string; placement: 'before' | 'after' } | null>(null);
  const presentations = usePromptReferencePresentations();

  if (references.length === 0) return null;

  const allowDrag = onReorder !== undefined || onPlaceInText !== undefined;

  return (
    <ul
      aria-label="Mentioned references"
      className="m-0 flex list-none flex-wrap items-center gap-1.5 border-b border-border-subtle bg-muted/15 px-3.5 pt-2.5 pb-2"
      data-ui="composer-references"
    >
      {references.map((ref, index) => {
        const spec = presentations.get(ref.kind)?.spec;
        const displayPath = referenceDisplayText(spec, ref, cwd);
        const canDrag = allowDrag && spec?.draggable !== false;
        const inlineInText = findReferenceTokenIndex(promptText, ref.token) >= 0;
        const isDropBefore = dropTarget?.id === ref.id && dropTarget.placement === 'before';
        const isDropAfter = dropTarget?.id === ref.id && dropTarget.placement === 'after';

        const handleDragStart = (event: DragEvent<HTMLLIElement>): void => {
          setDraggedId(ref.id);
          event.dataTransfer.effectAllowed = 'copyMove';
          event.dataTransfer.setData(REFERENCE_DRAG_MIME, ref.id);
          // Plain-text fallback is intentionally omitted when dragging mentions
          // onto the textarea so browser native drop doesn't paste raw text blindly.
        };

        const handleDragOver = (event: DragEvent<HTMLLIElement>): void => {
          if (onReorder === undefined || !hasDraggedReferenceType(event.dataTransfer)) return;
          if (draggedId === ref.id) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = 'move';
          const rect = event.currentTarget.getBoundingClientRect();
          const placement = event.clientX < rect.left + rect.width / 2 ? 'before' : 'after';
          setDropTarget({ id: ref.id, placement });
        };

        const handleDrop = (event: DragEvent<HTMLLIElement>): void => {
          if (onReorder === undefined || !hasDraggedReferenceType(event.dataTransfer)) return;
          event.preventDefault();
          event.stopPropagation();
          const incomingId = readDraggedReferenceId(event.dataTransfer) ?? draggedId;
          const rect = event.currentTarget.getBoundingClientRect();
          const placement = event.clientX < rect.left + rect.width / 2 ? 'before' : 'after';
          setDropTarget(null);
          setDraggedId(null);
          if (incomingId && incomingId !== ref.id) {
            onReorder(incomingId, ref.id, placement);
          }
        };

        return (
          <li
            key={ref.id}
            data-ui="composer-reference-chip"
            data-reference-kind={ref.kind}
            draggable={canDrag}
            onDragStart={handleDragStart}
            onDragOver={handleDragOver}
            onDragLeave={() => {
              if (dropTarget?.id === ref.id) setDropTarget(null);
            }}
            onDrop={handleDrop}
            onDragEnd={() => {
              setDraggedId(null);
              setDropTarget(null);
            }}
            className={cn(
              referenceChipVariants({
                tone: spec?.tone ?? 'neutral',
                layout: 'bar',
              }),
              'group/chip relative rounded-lg py-0.5 pr-1 pl-1.5',
              canDrag ? 'cursor-grab active:cursor-grabbing' : '',
              draggedId === ref.id ? 'opacity-45' : '',
            )}
          >
            {isDropBefore ? (
              <span
                aria-hidden="true"
                className="pointer-events-none absolute top-0.5 bottom-0.5 -left-1 w-0.5 rounded-full bg-primary"
              />
            ) : null}
            {isDropAfter ? (
              <span
                aria-hidden="true"
                className="pointer-events-none absolute top-0.5 -right-1 bottom-0.5 w-0.5 rounded-full bg-primary"
              />
            ) : null}
            {canDrag ? (
              <DotsSixVertical
                size={11}
                className="shrink-0 text-muted-foreground/60 group-hover/chip:text-muted-foreground"
                aria-hidden="true"
              />
            ) : null}
            <ReferenceChipView
              refItem={ref}
              layout="bar"
              cwd={cwd}
              inlineInText={inlineInText}
              triggerTitle={
                canDrag
                  ? `${displayPath} — click to inspect, or drag to reorder / drop into prompt`
                  : displayPath
              }
              index={index}
              totalCount={references.length}
              onRemove={onRemove}
              onUpdateReference={onUpdateReference}
              onPlaceInText={onPlaceInText}
              onRemoveFromText={onRemoveFromText}
              onMoveStep={onMoveStep}
            />
          </li>
        );
      })}
    </ul>
  );
}
