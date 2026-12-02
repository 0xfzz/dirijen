import { CaretRight, Sparkle } from '@phosphor-icons/react';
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
      <CollapsibleTrigger className="group/trig flex w-full items-center gap-2 px-3 py-2 text-left text-ui-md text-muted-foreground hover:bg-accent/40 hover:text-foreground">
        <Sparkle size={14} className="shrink-0" aria-hidden="true" />
        <span className="min-w-0 flex-1 font-medium">Thinking</span>
        <CaretRight
          size={13}
          className="shrink-0 transition-transform group-data-[state=open]/trig:rotate-90"
          aria-hidden="true"
        />
      </CollapsibleTrigger>
      <CollapsibleContent className="border-t border-border/50 px-3 py-2.5">
        <div className="text-ui-sm leading-relaxed whitespace-pre-wrap break-words text-muted-foreground [overflow-wrap:anywhere]">
          {block.text}
        </div>
      </CollapsibleContent>
    </Collapsible>
  );
}
