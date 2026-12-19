import type { Block } from '@dirijen/web-sdk';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@dirijen/web-sdk/ui';
import { CaretRight, Sparkle } from '@phosphor-icons/react';

type ThinkingBlock = Extract<Block, { type: 'thinking' }>;

/** Reasoning, collapsed by default into a quiet borderless disclosure row. */
export function ThinkingBlockView({ block }: { block: ThinkingBlock }) {
  return (
    <Collapsible data-block="thinking" className="min-w-0">
      <CollapsibleTrigger className="group/trig flex w-full items-center gap-1.5 rounded-md px-1 py-1 text-left text-ui-sm text-muted-foreground transition-colors hover:bg-muted/35 hover:text-foreground touch-or-compact:min-h-11 focus-visible:ring-inset">
        <Sparkle size={13} className="shrink-0 opacity-75" aria-hidden="true" />
        <span className="min-w-0 flex-1 font-normal">Thinking</span>
        <CaretRight
          size={12}
          className="shrink-0 opacity-0 transition-[transform,opacity] touch-or-compact:opacity-60 group-hover/trig:opacity-80 group-focus-visible/trig:opacity-80 group-data-[state=open]/trig:opacity-100 group-data-[state=open]/trig:rotate-90"
          aria-hidden="true"
        />
      </CollapsibleTrigger>
      <CollapsibleContent className="mt-1 ml-2 border-l border-border/70 py-0.5 pl-3">
        <div className="text-ui-sm leading-relaxed whitespace-pre-wrap text-muted-foreground [overflow-wrap:anywhere]">
          {block.text}
        </div>
      </CollapsibleContent>
    </Collapsible>
  );
}
