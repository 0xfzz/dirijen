import type { PromptReference } from '@dirijen/web-sdk';
import { Badge, Button, Popover, PopoverContent, PopoverTrigger } from '@dirijen/web-sdk/ui';
import { cn } from '@dirijen/web-sdk/ui/utils';
import { ArrowLeft, ArrowRight, At, X } from '@phosphor-icons/react';
import { useOptionalApp } from '../hooks/app-context.tsx';
import { splitRawLines } from '../lib/text-lines.ts';
import {
  GenericPromptReferencePreview,
  referenceChipLabel,
  referenceDisplayText,
  renderPromptReferenceNode,
  renderReferenceIcon,
  usePromptReferencePresentations,
} from './reference-presentations.tsx';

function referenceLineCountLabel(ref: PromptReference): string | null {
  if (ref.range !== undefined) {
    const count = ref.range.end - ref.range.start + 1;
    return count > 1 ? `${count}L` : null;
  }
  if (ref.snippet !== undefined && ref.snippet !== '') {
    const count = splitRawLines(ref.snippet).length;
    return count > 1 ? `${count}L` : null;
  }
  return null;
}

export interface ReferenceChipViewProps {
  readonly refItem: PromptReference;
  readonly layout: 'inline' | 'bar';
  readonly cwd?: string | undefined;
  readonly inlineInText?: boolean | undefined;
  readonly triggerTitle?: string | undefined;
  readonly index?: number | undefined;
  readonly totalCount?: number | undefined;
  readonly onRemove: (id: string) => void;
  readonly onUpdateReference?:
    | ((id: string, updater: (reference: PromptReference) => PromptReference) => void)
    | undefined;
  readonly onPlaceInText?: ((id: string) => void) | undefined;
  readonly onRemoveFromText?: ((id: string) => void) | undefined;
  readonly onMoveStep?: ((id: string, delta: -1 | 1) => void) | undefined;
}

export function ReferenceChipView({
  refItem,
  layout,
  cwd,
  inlineInText = layout === 'inline',
  triggerTitle,
  index = 0,
  totalCount = 1,
  onRemove,
  onUpdateReference,
  onPlaceInText,
  onRemoveFromText,
  onMoveStep,
}: ReferenceChipViewProps) {
  const app = useOptionalApp();
  const presentations = usePromptReferencePresentations();
  const presentation = presentations.get(refItem.kind);
  const spec = presentation?.spec;
  const resolveUrl = app?.client.attachmentUrl;
  const displayPath = referenceDisplayText(spec, refItem, cwd);
  const lineCountBadge = referenceLineCountLabel(refItem);
  const stopInInline = layout === 'inline';
  const displayName = referenceChipLabel(spec, refItem);
  const draggable = spec?.draggable !== false;
  const placeable = spec?.placeable !== false;
  const renderContext = { reference: refItem, layout, resolveUrl } as const;

  return (
    <>
      <Popover>
        <PopoverTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="xs"
            onMouseDown={stopInInline ? (event) => event.stopPropagation() : undefined}
            onClick={stopInInline ? (event) => event.stopPropagation() : undefined}
            className={cn(
              'h-auto min-h-0 min-w-0 font-normal hover:bg-transparent',
              layout === 'inline' ? 'gap-1 px-0 py-0' : 'gap-1.5 px-0.5 py-0.5',
            )}
            title={
              triggerTitle ??
              (draggable
                ? `${displayPath} — click to inspect, or drag to move`
                : `${displayPath} — click to inspect`)
            }
          >
            {spec?.renderChipContent !== undefined ? (
              renderPromptReferenceNode(presentation, spec.renderChipContent(renderContext))
            ) : (
              <>
                {renderReferenceIcon(presentation, renderContext)}
                <span
                  className={cn(
                    'min-w-0 truncate font-medium text-foreground',
                    layout === 'inline' ? 'max-w-36' : 'max-w-44',
                    spec?.sans === true ? `type-body` : `type-identifier`,
                  )}
                >
                  {displayName}
                </span>
                {lineCountBadge !== null ? (
                  layout === 'bar' ? (
                    <Badge variant="secondary" size="sm" className="shrink-0 text-ui-xs" mono>
                      {lineCountBadge}
                    </Badge>
                  ) : (
                    <span className="shrink-0 type-identifier text-muted-foreground">{lineCountBadge}</span>
                  )
                ) : null}
                {refItem.context !== undefined && refItem.context !== '' ? (
                  <Badge
                    variant="outline"
                    size="sm"
                    className={cn('shrink-0 text-ui-xs', layout === 'inline' && 'px-1 py-0')}
                    mono
                  >
                    {refItem.context}
                  </Badge>
                ) : null}
                {layout === 'inline' && spec?.inlineBadge !== undefined ? (
                  <Badge variant="outline" size="sm" className="shrink-0 text-ui-xs">
                    {spec.inlineBadge}
                  </Badge>
                ) : null}
              </>
            )}
            {layout === 'bar' && inlineInText ? (
              <Badge
                variant="outline"
                size="sm"
                className="shrink-0 border-primary/35 px-1 text-ui-xs text-primary"
                title="Placed inline inside the prompt"
                mono
              >
                @
              </Badge>
            ) : null}
          </Button>
        </PopoverTrigger>
        <PopoverContent side="top" align="start" className="w-100 popover-max-w p-3">
          {spec?.renderPreview !== undefined ? (
            renderPromptReferenceNode(
              presentation,
              spec.renderPreview({
                reference: refItem,
                resolveUrl,
                onRemove: () => onRemove(refItem.id),
                onUpdate: (next) => onUpdateReference?.(refItem.id, () => next),
              }),
            )
          ) : (
            <GenericPromptReferencePreview reference={refItem} presentation={presentation} cwd={cwd} />
          )}
          <div className="mt-2.5 flex flex-wrap items-center justify-between gap-1.5 border-t border-border-subtle pt-2">
            <div className="flex items-center gap-1">
              {onMoveStep !== undefined && totalCount > 1 ? (
                <>
                  <Button
                    type="button"
                    variant="outline"
                    size="icon-sm"
                    aria-label={`Move ${refItem.name} earlier`}
                    disabled={index === 0}
                    onClick={() => onMoveStep(refItem.id, -1)}
                    className="size-6 touch-or-compact:size-9"
                    title="Move earlier"
                  >
                    <ArrowLeft size={12} aria-hidden="true" />
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="icon-sm"
                    aria-label={`Move ${refItem.name} later`}
                    disabled={index === totalCount - 1}
                    onClick={() => onMoveStep(refItem.id, 1)}
                    className="size-6 touch-or-compact:size-9"
                    title="Move later"
                  >
                    <ArrowRight size={12} aria-hidden="true" />
                  </Button>
                </>
              ) : null}
              {inlineInText && onRemoveFromText !== undefined ? (
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  onClick={() => onRemoveFromText(refItem.id)}
                  className="h-6 gap-1 px-2 text-ui-xs touch-or-compact:min-h-11"
                >
                  <span>Tray only</span>
                </Button>
              ) : !inlineInText && placeable && onPlaceInText !== undefined ? (
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  onClick={() => onPlaceInText(refItem.id)}
                  className="h-6 gap-1 px-2 text-ui-xs touch-or-compact:min-h-11"
                  title="Insert @mention at current cursor (or drag chip into prompt)"
                >
                  <At size={11} aria-hidden="true" />
                  <span>Place in prompt</span>
                </Button>
              ) : null}
            </div>
            <Button
              type="button"
              variant="ghost"
              size="xs"
              onClick={() => onRemove(refItem.id)}
              className="h-6 px-2 text-ui-xs text-destructive touch-or-compact:min-h-11 hover:bg-destructive-soft hover:text-destructive"
            >
              Remove
            </Button>
          </div>
        </PopoverContent>
      </Popover>
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        aria-label={`Remove ${refItem.name}`}
        onMouseDown={stopInInline ? (event) => event.stopPropagation() : undefined}
        onClick={(event) => {
          if (stopInInline) event.stopPropagation();
          onRemove(refItem.id);
        }}
        className={cn(
          'shrink-0 rounded-full p-0 text-muted-foreground coarse:size-6 coarse:before:-inset-2.5 hover:text-foreground',
          layout === 'inline' ? 'size-4' : 'ml-0.5 size-5',
        )}
      >
        <X size={10} aria-hidden="true" />
      </Button>
    </>
  );
}
