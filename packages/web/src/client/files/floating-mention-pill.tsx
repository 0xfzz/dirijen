import type { PromptReference } from '@dirijen/web-sdk';
import { Button, useToast } from '@dirijen/web-sdk/ui';
import { resolvePortalContainer } from '@dirijen/web-sdk/ui/utils';
import { At, X } from '@phosphor-icons/react';
import type { CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import { mentionInComposer } from '@/lib/composer-mention.ts';
import type { FloatingAnchor } from '@/lib/mention-anchor.ts';

interface FloatingMentionPillProps {
  reference: PromptReference | null;
  anchor: FloatingAnchor | null;
  portalTarget?: HTMLElement | null | undefined;
  onClear: () => void;
  containerDataUi: string;
  buttonDataUi?: string;
  clearAriaLabel: string;
  labelMaxWidthClass?: string;
}

/**
 * Shared floating action pill shown when lines or diff hunks are selected
 * for one-click composer mentioning.
 */
export function FloatingMentionPill({
  reference,
  anchor,
  portalTarget,
  onClear,
  containerDataUi,
  buttonDataUi,
  clearAriaLabel,
  labelMaxWidthClass = 'max-w-44',
}: FloatingMentionPillProps) {
  const toast = useToast();
  if (reference === null || anchor === null) return null;

  return createPortal(
    <div
      className="fixed top-(--mention-top) left-(--mention-left) z-(--z-popover) flex max-w-[calc(100vw-24px)] items-center gap-1.5 rounded-full border border-border bg-card px-2.5 py-1 shadow-elev-2"
      style={
        {
          '--mention-top': `${anchor.top}px`,
          '--mention-left': `${anchor.left}px`,
        } as CSSProperties
      }
      data-ui={containerDataUi}
    >
      <span
        className={`truncate font-mono text-ui-xs text-muted-foreground ${labelMaxWidthClass}`}
        title={reference.detail}
      >
        {reference.name}
      </span>
      <Button
        type="button"
        variant="default"
        size="xs"
        shape="pill"
        className="gap-1 px-2.5"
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
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        shape="pill"
        aria-label={clearAriaLabel}
        onClick={onClear}
        className="size-6 text-muted-foreground hover:text-foreground"
      >
        <X size={12} aria-hidden="true" />
      </Button>
    </div>,
    resolvePortalContainer(portalTarget ?? null),
  );
}
