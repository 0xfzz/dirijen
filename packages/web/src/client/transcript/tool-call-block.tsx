import type { Block } from '@dirijen/web-sdk';
import { Badge, Collapsible, CollapsibleContent, CollapsibleTrigger, CopyButton } from '@dirijen/web-sdk/ui';
import { cn } from '@dirijen/web-sdk/ui/utils';
import {
  CaretRight,
  Check,
  CircleNotch,
  Clock,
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
import {
  extractFileChangesFromToolCall,
  type FileChangeEntry,
  isEditOrWriteTool,
} from './file-change-parser.ts';
import { toolStatus } from './status.ts';
import {
  extractReadableResult,
  isDuplicateOutputAndResult,
  isEmptyPlainObject,
  resolvedKind,
  resolveToolSummary,
  type ToolCallBlock,
  type ToolKind,
} from './tool-call-summary.ts';
import { useChangeExtractors } from './use-change-extractors.ts';

type DiffBlock = Extract<Block, { type: 'diff' }>;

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
      return <Trash size={14} className="shrink-0 text-destructive" aria-hidden="true" />;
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

function hasRenderableFileChange(entries: readonly FileChangeEntry[]): boolean {
  return (
    entries.length > 1 ||
    entries.some(
      (entry) => entry.content !== undefined || (entry.diffLines !== undefined && entry.diffLines.length > 0),
    )
  );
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
      <pre
        data-no-swipe="true"
        className="max-h-64 overflow-auto overscroll-x-contain rounded-md border border-border/70 bg-code p-2.5 font-mono text-ui-xs leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere]"
      >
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
export function ToolCallBlockView({
  block,
  linkedDiffs,
}: {
  block: ToolCallBlock;
  linkedDiffs?: readonly DiffBlock[] | undefined;
}) {
  const status = toolStatus(block.status);
  const extractors = useChangeExtractors();
  const fileChanges = useMemo(
    () => extractFileChangesFromToolCall(block, extractors, linkedDiffs),
    [block, extractors, linkedDiffs],
  );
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

  const displayInput = isEmptyPlainObject(block.input) ? undefined : block.input;
  const displayOutput = (block.output ?? '') !== '' ? block.output : undefined;
  const normalizedResult = useMemo(() => extractReadableResult(block.result), [block.result]);
  const displayResult =
    normalizedResult !== undefined &&
    (displayOutput === undefined || !isDuplicateOutputAndResult(displayOutput, normalizedResult))
      ? normalizedResult
      : undefined;

  const hasRenderableChanges = fileChanges.length > 0 && hasRenderableFileChange(fileChanges);
  const hasBody =
    hasRenderableChanges ||
    (fileChanges.length === 0 && displayInput !== undefined) ||
    displayResult !== undefined ||
    displayOutput !== undefined;
  // One state, one signal: only a genuinely executing call spins, `pending` waits.
  const isPending = block.status === 'pending';
  const isRunning = block.status === 'in_progress';
  const isDeclined = block.status === 'declined';
  const isFailed = block.status === 'failed';
  // A finished call already carries its quiet inline check; a `done` pill twice is noise.
  const showStatusBadge = block.status !== 'ok';
  const showAsCard = hasRenderableChanges || isFailed;
  const { action, target } = resolveToolSummary(block, primaryChange?.path, fileChanges.length);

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
          defaultOpen={isFailed}
          className={cn(
            'group/root overflow-hidden transition-colors',
            showAsCard
              ? cn('rounded-xl border bg-card', isFailed ? 'border-destructive-border' : 'border-border/80')
              : 'rounded-lg data-[state=open]:border data-[state=open]:border-border/80 data-[state=open]:bg-card',
          )}
        >
          <CollapsibleTrigger
            disabled={!hasBody}
            className={cn(
              'group/trig flex w-full items-center gap-2 text-left transition-colors touch-or-compact:min-h-11 focus-visible:ring-inset',
              showAsCard
                ? 'px-3 py-2'
                : 'rounded-md px-1 py-1 group-data-[state=open]/root:px-3 group-data-[state=open]/root:py-2',
              hasBody ? (showAsCard ? 'hover:bg-accent/40' : 'hover:bg-muted/35') : 'cursor-default',
            )}
          >
            <KindIcon kind={block.kind} name={block.name} writeMode={primaryChange?.mode} />
            <span
              className={cn(
                'text-ui-sm font-medium',
                showAsCard ? 'text-foreground' : 'text-foreground/85 group-hover/trig:text-foreground',
                target !== undefined ? 'shrink-0' : 'min-w-0 flex-1 truncate',
              )}
            >
              {action}
              {!showStatusBadge ? (
                <Check
                  size={12}
                  className="ml-1 inline-block align-[-1px] text-positive"
                  aria-label={status.label}
                />
              ) : null}
            </span>
            {target !== undefined ? (
              <span
                className="min-w-0 flex-1 truncate font-mono text-ui-xs text-muted-foreground"
                title={primaryChange?.path ?? target}
              >
                {target}
              </span>
            ) : null}
            {fileChanges.length > 0 ? (
              <DiffStats added={totalStats.added} removed={totalStats.removed} />
            ) : null}
            {showStatusBadge ? (
              <Badge variant={status.variant} size="sm" className="shrink-0 gap-1">
                {isRunning ? (
                  <CircleNotch size={12} className="shrink-0 animate-spin text-info" aria-hidden="true" />
                ) : isPending ? (
                  <Clock size={12} className="shrink-0 text-muted-foreground" aria-hidden="true" />
                ) : isFailed ? (
                  <WarningCircle size={12} className="shrink-0 text-destructive" aria-hidden="true" />
                ) : isDeclined ? (
                  <WarningCircle size={12} className="shrink-0 text-warning" aria-hidden="true" />
                ) : null}
                <span>{status.label}</span>
              </Badge>
            ) : null}
            {hasBody ? (
              <CaretRight
                size={12}
                className={cn(
                  'shrink-0 text-muted-foreground transition-[transform,opacity] group-data-[state=open]/trig:rotate-90',
                  showAsCard
                    ? 'touch-or-compact:opacity-60'
                    : 'opacity-0 touch-or-compact:opacity-60 group-hover/trig:opacity-80 group-focus-visible/trig:opacity-80 group-data-[state=open]/trig:opacity-100',
                )}
                aria-hidden="true"
              />
            ) : null}
          </CollapsibleTrigger>
          {hasBody ? (
            <CollapsibleContent className="space-y-2.5 border-t border-border/60 p-2.5">
              {hasRenderableChanges ? (
                <div className="space-y-2.5">
                  {changeItems.map(({ entry, itemKey }) => (
                    <FileChangeSurface key={itemKey} entry={entry} showHeader={changeItems.length > 1} />
                  ))}
                  {block.status === 'failed' && (displayResult ?? displayOutput) !== undefined ? (
                    <Payload label="error" value={displayResult ?? displayOutput} />
                  ) : null}
                </div>
              ) : (
                <>
                  <Payload label="input" value={displayInput} />
                  <Payload label="output" value={displayOutput} />
                  <Payload
                    label={block.status === 'failed' && displayOutput === undefined ? 'error' : 'result'}
                    value={displayResult}
                  />
                </>
              )}
            </CollapsibleContent>
          ) : null}
        </Collapsible>
      }
    />
  );
}
