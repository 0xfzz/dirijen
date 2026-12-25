import type { PromptReference } from '@dirijen/web-sdk';
import { cn } from '@dirijen/web-sdk/ui/utils';
import { REFERENCE_DRAG_MIME } from '../drag-mime.ts';
import { referenceChipVariants } from '../reference-chip.ts';
import { ReferenceChipView } from '../reference-chip-view.tsx';
import { usePromptReferencePresentations } from '../reference-presentations.tsx';

export function InlineMentionChip({
  refItem,
  cwd,
  onRemove,
  onRemoveFromText,
  onUpdateReference,
  onDragChipStart,
  onDragChipEnd,
}: {
  readonly refItem: PromptReference;
  readonly cwd?: string | undefined;
  readonly onRemove: (id: string) => void;
  readonly onRemoveFromText?: ((id: string) => void) | undefined;
  readonly onUpdateReference?:
    | ((id: string, updater: (reference: PromptReference) => PromptReference) => void)
    | undefined;
  readonly onDragChipStart: (id: string) => void;
  readonly onDragChipEnd: () => void;
}) {
  const presentations = usePromptReferencePresentations();
  const tone = presentations.get(refItem.kind)?.spec.tone ?? 'neutral';

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: draggable chip wrapper groups preview and remove controls
    <span
      data-ui="composer-reference-chip"
      data-reference-kind={refItem.kind}
      draggable
      onDragStart={(event) => {
        onDragChipStart(refItem.id);
        event.dataTransfer.effectAllowed = 'move';
        event.dataTransfer.setData(REFERENCE_DRAG_MIME, refItem.id);
      }}
      onDragEnd={onDragChipEnd}
      className={cn(
        referenceChipVariants({
          tone,
          layout: 'inline',
        }),
        `mx-1 cursor-grab select-none active:cursor-grabbing`,
      )}
    >
      <ReferenceChipView
        refItem={refItem}
        layout="inline"
        cwd={cwd}
        inlineInText
        onRemove={onRemove}
        onRemoveFromText={onRemoveFromText}
        onUpdateReference={onUpdateReference}
      />
    </span>
  );
}
