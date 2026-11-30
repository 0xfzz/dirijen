import {
  ArrowsLeftRight,
  CaretDown,
  CaretRight,
  Check,
  CircleNotch,
  Copy,
  FileText,
  Globe,
  Lightbulb,
  MagnifyingGlass,
  PencilSimple,
  Terminal,
  Trash,
  Wrench,
} from '@phosphor-icons/react';
import { type ReactNode, useState } from 'react';
import { Badge } from '@/components/ui/badge.tsx';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible.tsx';
import type { Block } from '../../shared/api.ts';
import { copyToClipboard, shortPath } from '../lib/format.ts';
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

function kindIcon(kind: ToolKind | undefined, name: string): ReactNode {
  if (kind !== undefined) return KIND_ICON[kind];
  const lower = name.toLowerCase();
  if (lower.includes('command') || lower.includes('bash') || lower.includes('shell')) {
    return KIND_ICON.execute;
  }
  if (
    lower.includes('grep') ||
    lower.includes('find') ||
    lower.includes('glob') ||
    lower.includes('search')
  ) {
    return KIND_ICON.search;
  }
  if (lower.includes('view') || lower.includes('read')) return KIND_ICON.read;
  if (lower.includes('edit') || lower.includes('write') || lower.includes('replace')) return KIND_ICON.edit;
  if (lower.includes('url') || lower.includes('web') || lower.includes('fetch')) return KIND_ICON.fetch;
  return KIND_ICON.other;
}

const INPUT_PREVIEW_KEYS = [
  'CommandLine',
  'command',
  'cmd',
  'AbsolutePath',
  'TargetFile',
  'file_path',
  'path',
  'SearchPath',
  'SearchDirectory',
  'Query',
  'query',
  'pattern',
  'Pattern',
  'Url',
  'url',
  'Description',
] as const;

/** Extract a concise 1-line summary of what the tool did so rows are scannable without expanding. */
export function summarizeToolInput(input: unknown): string | null {
  if (input === undefined || input === null) return null;
  if (typeof input === 'string') {
    const clean = input.replace(/\s+/g, ' ').trim();
    return clean === '' ? null : clean.length > 90 ? `${clean.slice(0, 89)}…` : clean;
  }
  if (typeof input !== 'object') return null;
  const record = input as Record<string, unknown>;
  for (const key of INPUT_PREVIEW_KEYS) {
    const raw = record[key];
    if (typeof raw !== 'string') continue;
    const clean = raw.replace(/\s+/g, ' ').trim();
    if (clean === '') continue;
    const formatted =
      key.toLowerCase().includes('path') || key === 'TargetFile' ? shortPath(clean, 3) : clean;
    return formatted.length > 90 ? `${formatted.slice(0, 89)}…` : formatted;
  }
  return null;
}

/** A labelled, monospace JSON or text payload with copy button. Rendered as a text node, never HTML. */
function Payload({ label, value }: { label: string; value: unknown }) {
  const [copied, setCopied] = useState(false);
  const text = stringifyUnknown(value);
  if (text === '') return null;
  return (
    <div className="min-w-0">
      <div className="mb-1 flex items-center justify-between gap-2">
        <span className="text-ui-2xs font-medium tracking-wide text-muted-foreground uppercase">{label}</span>
        <button
          type="button"
          onClick={() => {
            void copyToClipboard(text).then((ok) => {
              if (!ok) return;
              setCopied(true);
              setTimeout(() => setCopied(false), 1500);
            });
          }}
          className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-ui-2xs text-muted-foreground hover:bg-accent hover:text-foreground"
        >
          {copied ? (
            <Check size={10} aria-hidden="true" className="text-positive" />
          ) : (
            <Copy size={10} aria-hidden="true" />
          )}
          {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
      <pre className="max-h-64 overflow-auto rounded-md border border-border/60 bg-muted/40 p-2 font-mono text-ui-xs leading-relaxed whitespace-pre-wrap break-words [overflow-wrap:anywhere]">
        {text}
      </pre>
    </div>
  );
}

/**
 * ONE card for one tool call, whose status moves `pending → in_progress → ok`.
 * Shows a concise 1-line summary of the input/location right on the header row.
 */
export function ToolCallBlockView({ block }: { block: ToolCallBlock }) {
  const status = toolStatus(block.status);
  const hasBody = block.input !== undefined || block.result !== undefined || (block.output ?? '') !== '';
  const active = block.status === 'in_progress' || block.status === 'pending';
  const heading = block.title ?? block.name;
  const locationPreview =
    block.locations !== undefined && block.locations.length > 0 ? block.locations[0]?.path : undefined;
  const preview =
    block.title !== undefined && block.title !== block.name
      ? locationPreview
      : (summarizeToolInput(block.input) ?? locationPreview);

  return (
    <Collapsible
      data-block="tool_call"
      data-status={block.status}
      defaultOpen={block.status === 'failed'}
      className="overflow-hidden rounded-lg border border-border/80 bg-card"
    >
      <CollapsibleTrigger className="flex w-full items-center gap-2 px-3 py-1.5 text-left hover:bg-accent/40">
        <span className="shrink-0 text-muted-foreground">
          {active ? (
            <CircleNotch size={14} aria-hidden="true" className="animate-spin text-info" />
          ) : (
            kindIcon(block.kind, block.name)
          )}
        </span>
        <span className="shrink-0 text-ui-md font-medium">{heading}</span>
        {preview !== undefined && preview !== null ? (
          <span
            className="min-w-0 flex-1 truncate font-mono text-ui-xs text-muted-foreground"
            title={preview}
          >
            {preview}
          </span>
        ) : (
          <span className="flex-1" />
        )}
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
