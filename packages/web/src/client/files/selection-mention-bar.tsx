import type { PromptReference } from '@dirijen/web-sdk';
import { Button, defineSurface, IconButton, useToast } from '@dirijen/web-sdk/ui';
import { ArrowsOutLineVertical, At, ChatText, Check, Copy, X } from '@phosphor-icons/react';
import { mentionInComposer } from '@/lib/composer-mention.ts';
import { useCopyFeedback } from '@/lib/use-copy-feedback.ts';

interface SelectionMentionBarProps {
  readonly reference: PromptReference | null;
  readonly selectedText?: string | undefined;
  readonly rangeExtending?: boolean | undefined;
  readonly onToggleRangeExtend?: (() => void) | undefined;
  readonly onClear: () => void;
  readonly onComment?: (() => void) | undefined;
  readonly containerDataUi: string;
  readonly mentionButtonDataUi?: string | undefined;
  readonly clearAriaLabel?: string | undefined;
  readonly floating?: boolean | undefined;
}

export const SelectionMentionBar = defineSurface('selection.mentionBar', SelectionMentionBarView);

/**
 * Shared compact selection bar used for text highlights, code lines, and diff
 * rows. On touch/compact viewports it replaces floating popovers; native text
 * selections render it as a floating bottom bar.
 */
function SelectionMentionBarView({
  reference,
  selectedText,
  rangeExtending = false,
  onToggleRangeExtend,
  onClear,
  onComment,
  containerDataUi,
  mentionButtonDataUi,
  clearAriaLabel = 'Clear selection',
  floating = false,
}: SelectionMentionBarProps) {
  const toast = useToast();
  const { copied, copy } = useCopyFeedback();

  if (reference === null) return null;

  const rootClassName = floating
    ? 'fixed inset-x-3 bottom-[max(0.75rem,env(safe-area-inset-bottom))] z-(--z-popover) flex items-center justify-between gap-2 rounded-xl border border-border bg-popover px-3 py-2 text-popover-foreground shadow-elev-3'
    : 'flex shrink-0 items-center justify-between gap-2 border-t border-border bg-card px-2.5 py-1.5 shadow-elev-1';

  return (
    <div data-ui={containerDataUi} className={rootClassName}>
      <div className="min-w-0 flex-1">
        <div className="truncate type-identifier text-foreground" title={reference.detail}>
          {reference.name}
        </div>
        {rangeExtending ? (
          <div className="text-ui-xs text-brand">Tap another line number to complete range</div>
        ) : null}
      </div>

      <div className="flex shrink-0 items-center gap-1">
        {onToggleRangeExtend ? (
          <Button
            type="button"
            variant={rangeExtending ? 'secondary' : 'ghost'}
            size="xs"
            onClick={onToggleRangeExtend}
            className="h-9 gap-1 px-2 text-ui-xs"
            aria-label={rangeExtending ? 'Pick end line' : 'Extend range'}
            aria-pressed={rangeExtending}
            title="Tap a second line number to select a range"
          >
            <ArrowsOutLineVertical size={13} aria-hidden="true" />
            <span className="max-compact:hidden">{rangeExtending ? 'Pick end…' : 'Extend'}</span>
          </Button>
        ) : null}

        {selectedText !== undefined && selectedText !== '' ? (
          <IconButton
            type="button"
            variant="ghost"
            size="icon-sm"
            label="Copy selected lines"
            onClick={() => copy(selectedText, () => toast.push('Copied selected lines', 'info'))}
            className="size-9 text-muted-foreground hover:text-foreground"
          >
            {copied ? (
              <Check size={14} className="text-positive" aria-hidden="true" />
            ) : (
              <Copy size={14} aria-hidden="true" />
            )}
          </IconButton>
        ) : null}

        {onComment === undefined ? null : (
          <Button
            type="button"
            variant="secondary"
            size="xs"
            shape="pill"
            data-ui="review-comment-start"
            aria-label="Comment on selection"
            onClick={onComment}
            className="h-9 gap-1 px-3"
          >
            <ChatText size={13} aria-hidden="true" />
            <span className="max-compact:hidden">Comment</span>
          </Button>
        )}

        <Button
          type="button"
          variant="default"
          size="xs"
          shape="pill"
          data-ui={mentionButtonDataUi}
          aria-label="Mention selection"
          onClick={() => {
            mentionInComposer(reference);
            toast.push(`Added ${reference.name} to prompt`, 'info');
            onClear();
          }}
          className="h-9 gap-1 px-3"
        >
          <At size={13} aria-hidden="true" />
          <span className="max-compact:hidden">Mention</span>
        </Button>

        <IconButton
          type="button"
          variant="ghost"
          size="icon-sm"
          label={clearAriaLabel}
          onClick={onClear}
          className="size-9 text-muted-foreground hover:text-foreground"
        >
          <X size={14} aria-hidden="true" />
        </IconButton>
      </div>
    </div>
  );
}
