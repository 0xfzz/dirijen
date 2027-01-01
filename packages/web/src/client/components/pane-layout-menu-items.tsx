import type { PaneTemplateId } from '@dirijen/web-sdk';
import {
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  defineSurface,
} from '@dirijen/web-sdk/ui';
import { ArrowsCounterClockwise, Check } from '@phosphor-icons/react';
import { usePaneActions } from '../thread/pane-actions-context.tsx';
import { PaneTemplatePreview } from '../thread/pane-template-preview.tsx';
import { defaultTemplateForCount, findPaneTemplate, setupTemplateOptions } from '../thread/panes.ts';

function buildTemplateChoices(
  effectiveTemplate: PaneTemplateId,
  effectiveSlotCount: number,
  compact: boolean,
) {
  if (!compact) {
    return setupTemplateOptions().map((choice) => ({
      id: choice.id,
      previewId: choice.id,
      label: choice.label,
      active: choice.id === effectiveTemplate,
    }));
  }
  const rows = findPaneTemplate('rows-2');
  const singleTarget = defaultTemplateForCount(Math.max(2, effectiveSlotCount));
  const items = [
    {
      id: singleTarget,
      previewId: 'single' as PaneTemplateId,
      label: 'Single (swipe)',
      active: effectiveTemplate !== 'rows-2',
    },
  ];
  if (rows)
    items.push({
      id: rows.id,
      previewId: rows.id,
      label: rows.label,
      active: effectiveTemplate === 'rows-2',
    });
  return items;
}

export const PaneLayoutMenuItems = defineSurface('pane.layoutMenu', PaneLayoutMenuItemsView);

/** Shared layout and reset rows for the desktop template menu and compact pane switcher. */
function PaneLayoutMenuItemsView({
  effectiveTemplate,
  effectiveSlotCount,
  hasCustomSizes,
  onResetSizes,
}: {
  readonly effectiveTemplate: PaneTemplateId;
  readonly effectiveSlotCount: number;
  readonly hasCustomSizes: boolean;
  readonly onResetSizes: (() => void) | undefined;
}) {
  const { compact, onChangeTemplate } = usePaneActions();
  const choices = buildTemplateChoices(effectiveTemplate, effectiveSlotCount, compact);
  return (
    <>
      <DropdownMenuLabel className="text-ui-xs text-muted-foreground">Layout</DropdownMenuLabel>
      {choices.map((choice) => (
        <DropdownMenuItem
          key={choice.id}
          data-template-id={choice.id}
          onSelect={() => onChangeTemplate?.(choice.id)}
        >
          <PaneTemplatePreview template={choice.previewId} size="sm" className="shrink-0" />
          <span className="flex-1 truncate">{choice.label}</span>
          {choice.active ? <Check size={13} className="shrink-0 text-primary" aria-hidden="true" /> : null}
        </DropdownMenuItem>
      ))}
      {hasCustomSizes && onResetSizes !== undefined ? (
        <>
          <DropdownMenuSeparator />
          <DropdownMenuItem data-ui="reset-pane-sizes" onSelect={onResetSizes}>
            <ArrowsCounterClockwise size={13} className="shrink-0 text-muted-foreground" aria-hidden="true" />
            <span>Reset split sizes</span>
          </DropdownMenuItem>
        </>
      ) : null}
    </>
  );
}
