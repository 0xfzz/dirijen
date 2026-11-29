import { CaretDown, CaretRight, Lightbulb } from '@phosphor-icons/react';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible.tsx';
import type { Block } from '../../shared/api.ts';

type ThinkingBlock = Extract<Block, { type: 'thinking' }>;

/** Reasoning, collapsed by default; the full text is still rendered, just folded. */
export function ThinkingBlockView({ block }: { block: ThinkingBlock }) {
  return (
    <Collapsible
      data-block="thinking"
      className="overflow-hidden rounded-lg border border-border/70 bg-muted/25"
    >
      <CollapsibleTrigger className="flex w-full items-center gap-2 px-3 py-2 text-left text-ui-md text-muted-foreground hover:bg-accent/40 hover:text-foreground">
        <Lightbulb size={14} aria-hidden="true" className="shrink-0" />
        <span className="min-w-0 flex-1 font-medium">Thinking</span>
        <span className="shrink-0 text-muted-foreground" aria-hidden="true">
          <CaretRight size={12} className="[[data-state=open]_&]:hidden" />
          <CaretDown size={12} className="hidden [[data-state=open]_&]:inline" />
        </span>
      </CollapsibleTrigger>
      <CollapsibleContent className="border-t border-border/50 px-3 py-2.5">
        <div className="text-ui-sm leading-relaxed whitespace-pre-wrap break-words text-muted-foreground [overflow-wrap:anywhere]">
          {block.text}
        </div>
      </CollapsibleContent>
    </Collapsible>
  );
}
