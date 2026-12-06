import type { Block } from '@dirijen/web-sdk';
import { Badge, Collapsible, CollapsibleContent, CollapsibleTrigger, CopyButton } from '@dirijen/web-sdk/ui';
import { shortPath } from '@dirijen/web-sdk/ui/format';
import { cn } from '@dirijen/web-sdk/ui/utils';
import {
  CaretRight,
  Check,
  FilePlus,
  FileText,
  Globe,
  MagnifyingGlass,
  PencilSimple,
  Sparkle,
  Terminal,
  Trash,
  WarningCircle,
  Wrench,
} from '@phosphor-icons/react';
import { useMemo } from 'react';
import { DisplayTarget } from '../display/adapter.tsx';
import { DiffStats, FileChangeSurface } from './code-highlight.tsx';
import { stringifyUnknown } from './data.ts';
import { extractFileChangesFromToolCall, isEditOrWriteTool } from './file-change-parser.ts';
import { toolStatus } from './status.ts';

type ToolCallBlock = Extract<Block, { type: 'tool_call' }>;
type ToolKind = NonNullable<ToolCallBlock['kind']>;

function resolvedKind(kind: ToolKind | undefined, name: string): ToolKind {
  if (kind !== undefined) return kind;
  const lower = name.toLowerCase();
  if (lower.includes('command') || lower.includes('bash') || lower.includes('shell')) return 'execute';
  if (
    lower.includes('grep') ||
    lower.includes('find') ||
    lower.includes('glob') ||
    lower.includes('search')
  ) {
    return 'search';
  }
  if (lower.includes('view') || lower.includes('read')) return 'read';
  if (
    lower.includes('edit') ||
    lower.includes('write') ||
    lower.includes('replace') ||
    lower.includes('patch')
  ) {
    return 'edit';
  }
  if (lower.includes('url') || lower.includes('web') || lower.includes('fetch')) return 'fetch';
  return 'other';
}

function KindIcon({
  kind,
  name,
  writeMode,
}: {
  kind: ToolKind | undefined;
  name: string;
  writeMode?: 'edit' | 'write' | 'diff' | undefined;
}) {
  if (writeMode === 'write') {
    return <FilePlus size={14} className="shrink-0 text-positive" aria-hidden="true" />;
  }
  if (writeMode === 'edit' || writeMode === 'diff') {
    return <PencilSimple size={14} className="shrink-0 text-info" aria-hidden="true" />;
  }
  const k = resolvedKind(kind, name);
  const props = { size: 14, className: 'shrink-0 text-muted-foreground', 'aria-hidden': true as const };
  switch (k) {
    case 'read':
      return <FileText {...props} />;
    case 'edit':
    case 'move':
      return <PencilSimple size={14} className="shrink-0 text-info" aria-hidden="true" />;
    case 'delete':
      return <Trash {...props} />;
    case 'search':
      return <MagnifyingGlass {...props} />;
    case 'execute':
      return <Terminal {...props} />;
    case 'think':
      return <Sparkle {...props} />;
    case 'fetch':
      return <Globe {...props} />;
    default:
      return <Wrench {...props} />;
  }
}

const INPUT_PREVIEW_KEYS = [
  'CommandLine',
  'command',
  'cmd',
  'AbsolutePath',
  'Path',
  'TargetFile',
  'targetFile',
  'file_path',
  'filePath',
  'notebook_path',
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
      key.toLowerCase().includes('path') || key.toLowerCase().includes('file') ? shortPath(clean, 3) : clean;
    return formatted.length > 90 ? `${formatted.slice(0, 89)}…` : formatted;
  }
  return null;
}

/** A labelled, monospace JSON or text payload with copy button. Rendered as a text node, never HTML. */
function Payload({ label, value }: { label: string; value: unknown }) {
  const text = stringifyUnknown(value);
  if (text === '') return null;
  return (
    <div className="min-w-0">
      <div className="mb-1 flex items-center justify-between gap-2">
        <span className="text-ui-2xs font-medium text-muted-foreground">{label}</span>
        <CopyButton text={text} label={`Copy ${label}`} />
      </div>
      <pre className="max-h-64 overflow-auto rounded-md border border-border/60 bg-muted/40 p-2 font-mono text-ui-xs leading-relaxed whitespace-pre-wrap break-words [overflow-wrap:anywhere]">
        {text}
      </pre>
    </div>
  );
}

/**
 * ONE card for one tool call, whose status moves `pending → in_progress → ok`.
 * Edit and write tool calls from any harness automatically surface a highlighted
 * diff / code view with line stats and file context.
 */
export function ToolCallBlockView({ block }: { block: ToolCallBlock }) {
  const status = toolStatus(block.status);
  const fileChanges = useMemo(() => extractFileChangesFromToolCall(block), [block]);
  const isFileChange = fileChanges.length > 0 || isEditOrWriteTool(block);
  const primaryChange = fileChanges[0];
  const changeItems = useMemo(
    () => fileChanges.map((entry, seq) => ({ entry, itemKey: `${entry.mode}-${entry.path}-${seq}` })),
    [fileChanges],
  );

  const totalStats = useMemo(() => {
    let added = 0;
    let removed = 0;
    for (const entry of fileChanges) {
      added += entry.addedLines;
      removed += entry.removedLines;
    }
    return { added, removed };
  }, [fileChanges]);

  const hasBody =
    fileChanges.length > 0 ||
    block.input !== undefined ||
    block.result !== undefined ||
    (block.output ?? '') !== '';
  const active = block.status === 'in_progress' || block.status === 'pending';
  const heading = block.title ?? block.name;
  const locationPreview =
    block.locations !== undefined && block.locations.length > 0 ? block.locations[0]?.path : undefined;
  const rawPreview =
    primaryChange !== undefined && block.title === block.name
      ? shortPath(primaryChange.path, 3)
      : block.title !== undefined && block.title !== block.name
        ? (locationPreview ?? (primaryChange ? shortPath(primaryChange.path, 3) : undefined))
        : (summarizeToolInput(block.input) ??
          locationPreview ??
          (primaryChange ? shortPath(primaryChange.path, 3) : undefined));
  const preview =
    rawPreview !== undefined && rawPreview !== null && !heading.includes(rawPreview.replace(/^…\//, ''))
      ? rawPreview
      : undefined;

  const surfaceTintClass =
    primaryChange?.mode === 'write'
      ? 'border-positive/20 bg-positive-soft/35'
      : isFileChange
        ? 'border-info/20 bg-info-soft/35'
        : '';

  return (
    <DisplayTarget
      input={{
        id: `tool:${block.id}`,
        domain: 'tool.change',
        kind: block.name,
        surface: 'transcript',
        payload: block,
        context: { compact: false },
      }}
      fallback={
        <Collapsible
          data-block="tool_call"
          data-status={block.status}
          data-file-tool={isFileChange ? (primaryChange?.mode ?? 'edit') : undefined}
          defaultOpen={block.status === 'failed'}
          className={cn('overflow-hidden rounded-lg border border-border/80 bg-card', surfaceTintClass)}
        >
          <CollapsibleTrigger className="group/trig flex w-full items-center gap-2 px-3 py-1.5 text-left hover:bg-accent/40">
            {active ? (
              <span className="size-2 shrink-0 animate-pulse rounded-full bg-info" aria-hidden="true" />
            ) : (
              <KindIcon kind={block.kind} name={block.name} writeMode={primaryChange?.mode} />
            )}
            <span className="shrink-0 text-ui-md font-medium">{heading}</span>
            {preview !== undefined && preview !== null ? (
              <span
                className="min-w-0 flex-1 truncate font-mono text-ui-xs text-muted-foreground"
                title={primaryChange?.path ?? preview}
              >
                {preview}
              </span>
            ) : (
              <span className="flex-1" />
            )}
            {fileChanges.length > 0 ? (
              <DiffStats added={totalStats.added} removed={totalStats.removed} />
            ) : null}
            {block.status === 'ok' ? (
              <Check size={14} weight="bold" className="shrink-0 text-positive" aria-label={status.label} />
            ) : block.status === 'failed' ? (
              <Badge variant="destructive-subtle" size="sm" className="shrink-0 gap-1">
                <WarningCircle size={12} aria-hidden="true" />
                <span>{status.label}</span>
              </Badge>
            ) : (
              <Badge variant={status.variant} size="sm" className="shrink-0">
                {status.label}
              </Badge>
            )}
            {hasBody ? (
              <CaretRight
                size={13}
                className="shrink-0 text-muted-foreground transition-transform group-data-[state=open]/trig:rotate-90"
                aria-hidden="true"
              />
            ) : null}
          </CollapsibleTrigger>
          {hasBody ? (
            <CollapsibleContent className="space-y-2.5 border-t border-border/60 p-2.5">
              {fileChanges.length > 0 ? (
                <div className="space-y-2.5">
                  {changeItems.map(({ entry, itemKey }) => (
                    <FileChangeSurface key={itemKey} entry={entry} showHeader={changeItems.length > 1} />
                  ))}
                  {block.status === 'failed' && block.result !== undefined ? (
                    <Payload label="error" value={block.result} />
                  ) : null}
                </div>
              ) : (
                <>
                  <Payload label="input" value={block.input} />
                  {(block.output ?? '') !== '' ? <Payload label="output" value={block.output} /> : null}
                  <Payload label="result" value={block.result} />
                </>
              )}
            </CollapsibleContent>
          ) : null}
        </Collapsible>
      }
    />
  );
}
