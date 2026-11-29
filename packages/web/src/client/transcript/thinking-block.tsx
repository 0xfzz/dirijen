import type { Block } from '../../shared/api.ts';
import { Lightbulb } from '@phosphor-icons/react';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible.tsx';

type ThinkingBlock = Extract<Block, { type: 'thinking' }>;

/** Reasoning, collapsed by default; the full text is still rendered, just folded. */
export function ThinkingBlockView({ block }: { block: ThinkingBlock }) {
  return (
    <Collapsible data-block="thinking" className="rounded-lg border border-border/60 bg-muted/30">
      <CollapsibleTrigger
        variant="subtle"
        className="flex w-full items-center gap-2 px-3 py-2 text-left text-ui-sm text-muted-foreground"
      >
        <Lightbulb size={13} aria-hidden="true" className="shrink-0" />
        <span className="font-medium">Thinking</span>
      </CollapsibleTrigger>
      <CollapsibleContent className="px-3 pb-3">
        <div className="text-ui-sm leading-relaxed whitespace-pre-wrap break-words text-muted-foreground [overflow-wrap:anywhere]">
          {block.text}
        </div>
      </CollapsibleContent>
    </Collapsible>
  );
}
