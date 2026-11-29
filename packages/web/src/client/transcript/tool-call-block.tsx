import {
  ArrowsLeftRight,
  CaretDown,
  CaretRight,
  CircleNotch,
  FileText,
  Globe,
  Lightbulb,
  MagnifyingGlass,
  PencilSimple,
  Terminal,
  Trash,
  Wrench,
} from '@phosphor-icons/react';
import type { ReactNode } from 'react';
import { Badge } from '@/components/ui/badge.tsx';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible.tsx';
import type { Block } from '../../shared/api.ts';
import { stringifyUnknown } from './data.ts';
import { toolStatus } from './status.ts';

type ToolCallBlock = Extract<Block, { type: 'tool_call' }>;
type ToolKind = NonNullable<ToolCallBlock['kind']>;

const KIND_ICON: Record<ToolKind, ReactNode> = {
  read: <FileText size={14} aria-hidden="true" />,
  edit: <PencilSimple size={14} aria-hidden="true" />,
  delete: <Trash size={14} aria-hidden="true" />,
  move: <ArrowsLeftRight size={14} aria-hidden="true" />,
  search: <MagnifyingGlass size={14} aria-hidden="true" />,
  execute: <Terminal size={14} aria-hidden="true" />,
  think: <Lightbulb size={14} aria-hidden="true" />,
  fetch: <Globe size={14} aria-hidden="true" />,
  other: <Wrench size={14} aria-hidden="true" />,
};

function kindIcon(kind: ToolKind | undefined): ReactNode {
  return kind === undefined ? <Wrench size={14} aria-hidden="true" /> : KIND_ICON[kind];
}

/** A labelled, monospace JSON or text payload. Rendered as a text node, never HTML. */
function Payload({ label, value }: { label: string; value: unknown }) {
  const text = stringifyUnknown(value);
  if (text === '') return null;
  return (
    <div className="min-w-0">
      <div className="mb-1 text-ui-2xs font-medium tracking-wide text-muted-foreground uppercase">
        {label}
      </div>
      <pre className="max-h-64 overflow-auto rounded-md border border-border/60 bg-muted/40 p-2 font-mono text-ui-xs leading-relaxed whitespace-pre-wrap break-words [overflow-wrap:anywhere]">
        {text}
      </pre>
    </div>
  );
}

/**
 * ONE card for one tool call, whose status moves `pending → in_progress → ok`.
 * The whole point (PLAN §4.3, FR-9): a call and its result are the same card,
 * never two unrelated rows.
 */
export function ToolCallBlockView({ block }: { block: ToolCallBlock }) {
  const status = toolStatus(block.status);
  const hasBody = block.input !== undefined || block.result !== undefined || (block.output ?? '') !== '';
  const active = block.status === 'in_progress' || block.status === 'pending';
  const heading = block.title ?? block.name;

  return (
    <Collapsible
      data-block="tool_call"
      data-status={block.status}
      defaultOpen={block.status === 'failed'}
      className="overflow-hidden rounded-lg border border-border/80 bg-card"
    >
      <CollapsibleTrigger className="flex w-full items-center gap-2 px-3 py-2 text-left hover:bg-accent/40">
        <span className="shrink-0 text-muted-foreground">
          {active ? (
            <CircleNotch size={14} aria-hidden="true" className="animate-spin" />
          ) : (
            kindIcon(block.kind)
          )}
        </span>
        <span className="min-w-0 flex-1 truncate text-ui-md font-medium">{heading}</span>
        {block.locations !== undefined && block.locations.length > 0 ? (
          <span className="hidden max-w-48 truncate font-mono text-ui-2xs text-muted-foreground wide:inline">
            {block.locations[0]?.path}
          </span>
        ) : null}
        <Badge variant={status.variant} size="sm" className="shrink-0">
          {status.label}
        </Badge>
        {hasBody ? (
          <span className="shrink-0 text-muted-foreground" aria-hidden="true">
            <CaretRight size={12} className="[[data-state=open]_&]:hidden" />
            <CaretDown size={12} className="hidden [[data-state=open]_&]:inline" />
          </span>
        ) : null}
      </CollapsibleTrigger>
      {hasBody ? (
        <CollapsibleContent className="space-y-2 border-t border-border/60 p-3">
          <Payload label="input" value={block.input} />
          {(block.output ?? '') !== '' ? <Payload label="output" value={block.output} /> : null}
          <Payload label="result" value={block.result} />
          <div className="font-mono text-ui-2xs text-muted-foreground">{block.id}</div>
        </CollapsibleContent>
      ) : null}
    </Collapsible>
  );
}
