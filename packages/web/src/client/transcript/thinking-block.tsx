import type { Block } from '@dirijen/web-sdk';
import { AnimatedCollapsibleContent, Collapsible, CollapsibleTrigger, LiveAppear } from '@dirijen/web-sdk/ui';
import { CaretRight, Sparkle } from '@phosphor-icons/react';
import { useRef } from 'react';

type ThinkingBlock = Extract<Block, { type: 'thinking' }>;

function fingerprintThinking(text: string): string {
  let hash = 2166136261;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return `${(hash >>> 0).toString(36)}:${text.length}`;
}

/**
 * Keep one thinking block's appear key stable while streamed text only grows,
 * while still resetting when a keyed list slot is reused for a different block.
 */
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

/** Reasoning, collapsed by default into a quiet borderless disclosure row. */
export function ThinkingBlockView({
  block,
  sessionId,
  live = true,
}: {
  block: ThinkingBlock;
  sessionId?: string | undefined;
  live?: boolean | undefined;
}) {
  const appearKey = useThinkingAppearKey(sessionId, block.text);
  return (
    <LiveAppear live={live} appearKey={appearKey} className="min-w-0">
      <Collapsible data-block="thinking" className="min-w-0">
        <CollapsibleTrigger className="group/trig -ml-1 flex w-full items-center gap-1.5 rounded-md px-1 py-1 text-left touch-or-compact:ml-0 touch-or-compact:px-0 text-ui-sm text-muted-foreground transition-colors hover:bg-muted/35 hover:text-foreground touch-or-compact:min-h-11 focus-visible:ring-inset">
          <Sparkle size={13} className="shrink-0 opacity-75" aria-hidden="true" />
          <span className="min-w-0 flex-1 font-normal">Thinking</span>
          <CaretRight
            size={12}
            className="shrink-0 opacity-0 transition-[transform,opacity] touch-or-compact:opacity-60 group-hover/trig:opacity-80 group-focus-visible/trig:opacity-80 group-data-[state=open]/trig:opacity-100 group-data-[state=open]/trig:rotate-90"
            aria-hidden="true"
          />
        </CollapsibleTrigger>
        <AnimatedCollapsibleContent>
          <div className="mt-1 ml-2 border-l border-border py-0.5 pl-3">
            <div className="type-body-secondary whitespace-pre-wrap text-muted-foreground wrap-anywhere">
              {block.text}
            </div>
          </div>
        </AnimatedCollapsibleContent>
      </Collapsible>
    </LiveAppear>
  );
}
