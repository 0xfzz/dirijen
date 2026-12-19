import type { PromptReference } from '@dirijen/web-sdk';
import { Button, useToast } from '@dirijen/web-sdk/ui';
import { copyToClipboard } from '@dirijen/web-sdk/ui/format';
import { ArrowsOutLineVertical, At, Check, Copy, X } from '@phosphor-icons/react';
import { useState } from 'react';
import { mentionInComposer } from '@/lib/composer-mention.ts';

interface MobileSelectionBarProps {
  readonly reference: PromptReference | null;
  readonly selectedText: string;
  readonly rangeExtending: boolean;
  readonly onToggleRangeExtend: () => void;
  readonly onClear: () => void;
  readonly containerDataUi: string;
  readonly mentionButtonDataUi?: string;
}

/**
 * Docked bottom selection bar for touch/compact viewports, replacing floating
 * popovers so OS text-selection callouts, code lines, and footers never collide.
 */
export function MobileSelectionBar({
  reference,
  selectedText,
  rangeExtending,
  onToggleRangeExtend,
  onClear,
  containerDataUi,
  mentionButtonDataUi,
}: MobileSelectionBarProps) {
  const toast = useToast();
  const [copied, setCopied] = useState(false);

  if (reference === null) return null;

  return (
    <div
      data-ui={containerDataUi}
      className="flex shrink-0 items-center justify-between gap-2 border-t border-border bg-card px-2.5 py-1.5 shadow-elev-1"
    >
      <div className="min-w-0 flex-1">
        <div className="truncate font-mono text-ui-xs font-medium text-foreground" title={reference.detail}>
          {reference.name}
        </div>
        {rangeExtending ? (
          <div className="text-ui-2xs text-brand">Tap another line number to complete range</div>
        ) : null}
      </div>

      <div className="flex shrink-0 items-center gap-1">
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

        {selectedText !== '' ? (
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label="Copy selected lines"
            onClick={() => {
              void copyToClipboard(selectedText).then((ok) => {
                if (!ok) return;
                setCopied(true);
                toast.push('Copied selected lines', 'info');
                setTimeout(() => setCopied(false), 1500);
              });
            }}
            className="size-9 text-muted-foreground hover:text-foreground"
          >
            {copied ? (
              <Check size={14} className="text-positive" aria-hidden="true" />
            ) : (
              <Copy size={14} aria-hidden="true" />
            )}
          </Button>
        ) : null}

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

        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label="Clear selection"
          onClick={onClear}
          className="size-9 text-muted-foreground hover:text-foreground"
        >
          <X size={14} aria-hidden="true" />
        </Button>
      </div>
    </div>
  );
}
