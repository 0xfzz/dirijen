import type { Block } from '@dirijen/web-sdk';
import { AnimatedCollapsibleContent, Collapsible, CollapsibleTrigger, LiveAppear } from '@dirijen/web-sdk/ui';
import { cn } from '@dirijen/web-sdk/ui/utils';
import { CaretRight, Sparkle } from '@phosphor-icons/react';
import { useEffect, useRef, useState } from 'react';

type ThinkingBlock = Extract<Block, { type: 'thinking' }>;

function fingerprintThinking(text: string): string {
  let hash = 2166136261;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return `${(hash >>> 0).toString(36)}:${text.length}`;
}

/** Keep one thinking block's appear key stable while streamed text grows. */
function useThinkingAppearKey(sessionId: string | undefined, text: string): string {
  const identityRef = useRef<{ sessionId: string | undefined; key: string; text: string } | null>(null);
  let identity = identityRef.current;
  if (
    identity === null ||
    identity.sessionId !== sessionId ||
    (text !== identity.text && !text.startsWith(identity.text) && !identity.text.startsWith(text))
  ) {
    identity = {
      sessionId,
      key: `${sessionId ?? ''}:thinking:${fingerprintThinking(text)}`,
      text,
    };
    identityRef.current = identity;
  } else if (identity.text !== text) {
    identity = { ...identity, text };
    identityRef.current = identity;
  }
  return identity.key;
}

/** Show the most recent lines while thinking so the 3-line preview stays alive. */
function tailThinkingPreview(text: string, maxLines = 3): string {
  const trimmed = text.trimEnd();
  if (trimmed === '') return '';
  const lines = trimmed
    .split('\n')
    .filter((line, index, arr) => line.trim() !== '' || index < arr.length - 1);
  return lines.length <= maxLines ? lines.join('\n') : lines.slice(-maxLines).join('\n');
}

/**
 * Reasoning row. While actively streaming, displays a breathing sparkle,
 * softly shimmering "Thinking…" label, and a 3-line bottom-faded live preview
 * that smoothly folds away into a collapsed "Thought" row when finished.
 */
export function ThinkingBlockView({
  block,
  sessionId,
  live = true,
  activeStreaming = false,
  appearKey: externalAppearKey,
}: {
  block: ThinkingBlock;
  sessionId?: string | undefined;
  live?: boolean | undefined;
  activeStreaming?: boolean | undefined;
  appearKey?: string | undefined;
}) {
  const generatedKey = useThinkingAppearKey(sessionId, block.text);
  const appearKey = externalAppearKey ?? generatedKey;
  const [userOpen, setUserOpen] = useState<boolean | null>(null);
  const wasActiveRef = useRef(activeStreaming);
  const settledFromActive = wasActiveRef.current && !activeStreaming;
  const lastPreviewModeRef = useRef(false);

  useEffect(() => {
    wasActiveRef.current = activeStreaming;
  }, [activeStreaming]);

  const hasText = block.text.trim().length > 0;
  const showLivePreview = activeStreaming && hasText && userOpen !== true && userOpen !== false;
  const open = userOpen ?? (activeStreaming && hasText);

  if (open) {
    lastPreviewModeRef.current = showLivePreview;
  }
  const renderPreview = open ? showLivePreview : lastPreviewModeRef.current;

  const handleOpenChange = (next: boolean) => {
    if (showLivePreview) {
      // First click on a live preview opens the full reasoning text.
      setUserOpen(true);
      return;
    }
    setUserOpen(next);
  };

  const previewText = renderPreview ? tailThinkingPreview(block.text) : block.text;

  return (
    <LiveAppear live={live} appearKey={appearKey} className="min-w-0">
      <Collapsible
        open={open}
        onOpenChange={handleOpenChange}
        data-block="thinking"
        data-streaming={activeStreaming ? 'true' : undefined}
        className="min-w-0"
      >
        <CollapsibleTrigger className="group/trig -ml-1 flex w-full items-center gap-1.5 rounded-md px-1 py-1 text-left touch-or-compact:ml-0 touch-or-compact:px-0 text-ui-sm text-muted-foreground transition-colors hover:bg-muted/35 hover:text-foreground touch-or-compact:min-h-11 focus-visible:ring-inset">
          <Sparkle
            size={13}
            className={cn(
              'shrink-0 transition-opacity',
              activeStreaming ? 'ui-thinking-breathe text-foreground/80' : 'opacity-75',
            )}
            aria-hidden="true"
          />
          <span
            key={activeStreaming ? 'thinking-active' : 'thinking-settled'}
            className={cn(
              'min-w-0 flex-1 font-normal',
              activeStreaming && 'ui-text-shimmer',
              !activeStreaming && settledFromActive && 'ui-status-swap',
            )}
          >
            {activeStreaming ? 'Thinking…' : 'Thought'}
          </span>
          <CaretRight
            size={12}
            className="shrink-0 opacity-0 transition-[transform,opacity] touch-or-compact:opacity-60 group-hover/trig:opacity-80 group-focus-visible/trig:opacity-80 group-data-[state=open]/trig:opacity-100 group-data-[state=open]/trig:rotate-90"
            aria-hidden="true"
          />
        </CollapsibleTrigger>
        <AnimatedCollapsibleContent>
          <div className="mt-1 ml-2 border-l border-border py-0.5 pl-3">
            {renderPreview ? (
              <div
                data-slot="thinking-live-preview"
                className="type-body-secondary line-clamp-3 whitespace-pre-wrap text-muted-foreground wrap-anywhere ui-thinking-preview-mask"
              >
                {previewText}
              </div>
            ) : (
              <div className="type-body-secondary whitespace-pre-wrap text-muted-foreground wrap-anywhere">
                {block.text}
              </div>
            )}
          </div>
        </AnimatedCollapsibleContent>
      </Collapsible>
    </LiveAppear>
  );
}
