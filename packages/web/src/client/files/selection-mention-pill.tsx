import type { PromptReference } from '@dirijen/web-sdk';
import { Button, defineSurface, IconButton, useToast } from '@dirijen/web-sdk/ui';
import { cn, resolvePortalContainer } from '@dirijen/web-sdk/ui/utils';
import { At, ChatText, X } from '@phosphor-icons/react';
import type { CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import { mentionInComposer } from '@/lib/composer-mention.ts';
import type { FloatingAnchor } from '@/lib/mention-anchor.ts';

interface SelectionMentionPillProps {
  reference: PromptReference | null;
  anchor: FloatingAnchor | null;
  portalTarget?: Element | null | undefined;
  onClear: () => void;
  /** Offers a second action on the same selection, for review comments on diffs. */
  onComment?: (() => void) | undefined;
  containerDataUi: string;
  buttonDataUi?: string;
  clearAriaLabel: string;
  labelMaxWidthClass?: string;
}

export const SelectionMentionPill = defineSurface('selection.mentionPill', SelectionMentionPillView);

/**
 * Shared floating action pill shown for text highlights, code line selections,
 * and diff row selections.
 */
function SelectionMentionPillView({
  reference,
  anchor,
  portalTarget,
  onClear,
  onComment,
  containerDataUi,
  buttonDataUi,
  clearAriaLabel,
  labelMaxWidthClass = 'max-w-44',
}: SelectionMentionPillProps) {
  const toast = useToast();
  if (reference === null || anchor === null) return null;

  return createPortal(
    <div
      data-slot="selection-mention-pill"
      className="fixed top-(--mention-top) left-(--mention-left) z-(--z-popover) flex popover-max-w items-center gap-1 rounded-xl border border-border bg-popover p-1 pl-3 text-popover-foreground shadow-elev-3"
      style={
        {
          '--mention-top': `${anchor.top}px`,
          '--mention-left': `${anchor.left}px`,
        } as CSSProperties
      }
      data-ui={containerDataUi}
    >
      <span
        className={cn('truncate text-muted-foreground type-identifier', labelMaxWidthClass)}
        title={reference.detail}
      >
        {reference.name}
      </span>
      <span className="mx-0.5 h-4 w-px shrink-0 bg-border" aria-hidden="true" />
      <Button
        type="button"
        variant="default"
        size="xs"
        className="h-7 gap-1.5 rounded-lg px-2.5"
        onPointerDown={(event) => event.preventDefault()}
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => {
          mentionInComposer(reference);
          toast.push(`Added ${reference.name} to prompt`, 'info');
          onClear();
        }}
        data-ui={buttonDataUi}
      >
        <At size={12} aria-hidden="true" />
        <span>Mention</span>
      </Button>
      {onComment === undefined ? null : (
        <Button
          type="button"
          variant="secondary"
          size="xs"
          className="h-7 gap-1.5 rounded-lg px-2.5"
          data-ui="review-comment-start"
          onPointerDown={(event) => event.preventDefault()}
          onMouseDown={(event) => event.preventDefault()}
          onClick={onComment}
        >
          <ChatText size={12} aria-hidden="true" />
          <span>Comment</span>
        </Button>
      )}
      <IconButton
        type="button"
        variant="ghost"
        size="icon-sm"
        label={clearAriaLabel}
        onClick={onClear}
        className="rounded-lg text-muted-foreground hover:text-foreground"
      >
        <X size={14} aria-hidden="true" />
      </IconButton>
    </div>,
    resolvePortalContainer(portalTarget ?? null) ?? document.body,
  );
}
