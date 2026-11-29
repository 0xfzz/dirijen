import type { Block } from '../../shared/api.ts';
import { CaretDown, CaretRight, FileText } from '@phosphor-icons/react';
import { Badge } from '@/components/ui/badge.tsx';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible.tsx';

type DiffBlock = Extract<Block, { type: 'diff' }>;

const CHANGE_LABEL: Record<NonNullable<DiffBlock['change']>, string> = {
  create: 'added',
  edit: 'edited',
  delete: 'deleted',
  move: 'moved',
};

/** A file change. The unified diff is data: shown as monospace text, never parsed. */
export function DiffBlockView({ block }: { block: DiffBlock }) {
  const change = block.change;
  const hasBody = (block.unified ?? '') !== '';
  return (
    <Collapsible
      data-block="diff"
      className="overflow-hidden rounded-lg border border-border bg-card"
    >
      <CollapsibleTrigger className="flex w-full items-center gap-2 px-3 py-2 text-left hover:bg-accent/50">
        <FileText size={14} aria-hidden="true" className="shrink-0 text-muted-foreground" />
        <span className="min-w-0 flex-1 truncate font-mono text-ui-sm">{block.path}</span>
        <Badge variant="outline" className="shrink-0">
          {change === undefined ? 'changed' : CHANGE_LABEL[change]}
        </Badge>
        {hasBody ? (
          <span className="shrink-0 text-muted-foreground" aria-hidden="true">
            <CaretRight size={12} className="[[data-state=open]_&]:hidden" />
            <CaretDown size={12} className="hidden [[data-state=open]_&]:inline" />
          </span>
        ) : null}
      </CollapsibleTrigger>
      {hasBody ? (
        <CollapsibleContent className="border-t border-border/60">
          <pre className="max-h-80 overflow-auto p-3 font-mono text-ui-xs leading-relaxed whitespace-pre">
            {block.unified}
          </pre>
        </CollapsibleContent>
      ) : null}
    </Collapsible>
  );
}
