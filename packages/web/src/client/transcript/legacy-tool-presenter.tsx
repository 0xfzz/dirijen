/**
 * Legacy fallback presenter for persisted logs / third-party adapters that
 * predate canonical `activity`. All vendor-name/payload heuristics live behind
 * this module; new canonical events never call these code paths.
 */
import type { Block, ToolFileChange, ToolOperation } from '@dirijen/web-sdk';
import { CopyButton } from '@dirijen/web-sdk/ui';
import { useMemo } from 'react';
import { splitTextLines } from '@/lib/text-lines.ts';
import { FileChangeSurface } from './code-highlight.tsx';
import { stringifyUnknown } from './data.ts';
import {
  extractFileChangesFromToolCall,
  type FileChangeEntry,
  isEditOrWriteTool,
} from './file-change-parser.ts';
import { FileChangeBody } from './tool-bodies/file-change-body.tsx';
import {
  extractReadableResult,
  isDuplicateOutputAndResult,
  isEmptyPlainObject,
  resolveToolSummary,
  type ToolCallBlock,
} from './tool-call-summary.ts';
import { toolKindDescriptor } from './tool-descriptors.ts';
import { useChangeExtractors } from './use-change-extractors.ts';

type DiffBlock = Extract<Block, { type: 'diff' }>;

export interface LegacyToolModel {
  readonly kind: 'legacy';
  readonly operation: ToolOperation;
  readonly action: string;
  readonly target?: string | undefined;
  readonly fileChanges: FileChangeEntry[];
  readonly primaryChange?: FileChangeEntry | undefined;
  readonly totalStats: { readonly added: number; readonly removed: number };
  readonly displayInput: unknown;
  readonly displayOutput?: string | undefined;
  readonly displayResult: unknown;
  readonly hasRenderableChanges: boolean;
  readonly hasBody: boolean;
  readonly isFileChange: boolean;
  readonly showAsCard: boolean;
  readonly legacyWriteMode?: 'edit' | 'write' | 'diff' | undefined;
  readonly changes: readonly ToolFileChange[];
}

export function useLegacyToolModel(
  block: ToolCallBlock,
  linkedDiffs?: readonly DiffBlock[],
): LegacyToolModel {
  const extractors = useChangeExtractors();
  const fileChanges = useMemo(
    () => extractFileChangesFromToolCall(block, extractors, linkedDiffs),
    [block, extractors, linkedDiffs],
  );
  const normalizedResult = useMemo(() => extractReadableResult(block.result), [block.result]);
  const totalStats = useMemo(() => {
    let added = 0;
    let removed = 0;
    for (const entry of fileChanges) {
      added += entry.addedLines;
      removed += entry.removedLines;
    }
    return { added, removed };
  }, [fileChanges]);
  const primaryChange = fileChanges[0];
  const displayInput = isEmptyPlainObject(block.input) ? undefined : block.input;
  const displayOutput = (block.output ?? '') !== '' ? block.output : undefined;
  const displayResult =
    normalizedResult !== undefined &&
    (displayOutput === undefined || !isDuplicateOutputAndResult(displayOutput, normalizedResult))
      ? normalizedResult
      : undefined;
  const hasRenderableChanges = fileChanges.some(
    (entry) => entry.content !== undefined || (entry.diffLines !== undefined && entry.diffLines.length > 0),
  );
  const hasBody =
    (fileChanges.length > 0 && hasRenderableChanges) ||
    (fileChanges.length === 0 && displayInput !== undefined) ||
    displayResult !== undefined ||
    displayOutput !== undefined;
  const isFileChange = fileChanges.length > 0 || isEditOrWriteTool(block);
  const { action, target } = resolveToolSummary(block, primaryChange?.path, fileChanges.length);
  const isFailed = block.status === 'failed';
  const changes: ToolFileChange[] = fileChanges.map((entry) => ({
    path: entry.path,
    change: entry.mode === 'write' ? 'create' : 'edit',
    ...(entry.diffLines !== undefined
      ? {
          unified: entry.diffLines
            .map((line) =>
              line.kind === 'add'
                ? `+${line.text}`
                : line.kind === 'remove'
                  ? `-${line.text}`
                  : line.kind === 'context'
                    ? ` ${line.text}`
                    : line.text,
            )
            .join('\n'),
        }
      : {}),
    ...(entry.content !== undefined
      ? {
          unified: splitTextLines(entry.content)
            .map((line) => `+${line}`)
            .join('\n'),
        }
      : {}),
    addedLines: entry.addedLines,
    removedLines: entry.removedLines,
  }));
  return {
    kind: 'legacy',
    operation: legacyOperation(block),
    action,
    target,
    fileChanges,
    primaryChange,
    totalStats,
    displayInput,
    displayOutput,
    displayResult,
    hasRenderableChanges,
    hasBody,
    isFileChange,
    showAsCard: hasRenderableChanges || isFailed,
    ...(primaryChange?.mode !== undefined ? { legacyWriteMode: primaryChange.mode } : {}),
    changes,
  };
}

function legacyOperation(block: ToolCallBlock): ToolOperation {
  const mapped = block.kind === undefined ? 'other' : toolKindDescriptor(block.kind).operation;
  if (mapped !== 'other') return mapped;
  return block.name.toLowerCase().startsWith('mcp') ? 'mcp' : 'other';
}

function unwrapLegacyErrorText(value: unknown): string {
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'object' && value !== null) {
    const record = value as Record<string, unknown>;
    if (typeof record['error'] === 'string') return record['error'].trim();
    if (typeof record['stderr'] === 'string') return record['stderr'].trim();
    if (typeof record['output'] === 'string') return record['output'].trim();
  }
  return stringifyUnknown(value).trim();
}

/** Labelled monospace JSON/text payload with copy (legacy raw fallback). */
export function LegacyPayload({
  label,
  value,
  destructive = false,
}: {
  label: string;
  value: unknown;
  destructive?: boolean;
}) {
  const text = stringifyUnknown(value);
  if (text === '') return null;
  return (
    <div className="min-w-0">
      <div className="mb-1 flex items-center justify-between gap-2">
        <span
          className={
            destructive ? 'type-overline text-destructive' : 'text-ui-xs font-medium text-muted-foreground'
          }
        >
          {label}
        </span>
        <CopyButton text={text} label={`Copy ${label}`} />
      </div>
      <pre
        data-no-swipe="true"
        className={
          destructive
            ? 'max-h-64 overflow-auto overscroll-x-contain rounded-md border border-destructive-border bg-destructive-soft p-2.5 type-code whitespace-pre-wrap wrap-anywhere text-destructive'
            : 'max-h-64 overflow-auto overscroll-x-contain rounded-md border border-border bg-code p-2.5 type-code whitespace-pre-wrap wrap-anywhere'
        }
      >
        {text}
      </pre>
    </div>
  );
}

export function LegacyToolBody({ block, model }: { block: ToolCallBlock; model: LegacyToolModel }) {
  const isFailed = block.status === 'failed';
  if (model.hasRenderableChanges) {
    return (
      <div className="space-y-2.5">
        {model.fileChanges.map((entry) => (
          <FileChangeSurface
            key={`${entry.mode}-${entry.path}-${entry.addedLines}-${entry.removedLines}-${entry.content?.slice(0, 16) ?? entry.diffLines?.[0]?.text ?? ''}`}
            entry={entry}
            showHeader={model.fileChanges.length > 1}
          />
        ))}
        {isFailed && (model.displayResult ?? model.displayOutput) !== undefined ? (
          <LegacyPayload label="Error" value={model.displayResult ?? model.displayOutput} destructive />
        ) : null}
      </div>
    );
  }
  if (model.fileChanges.length > 0) {
    return (
      <div className="space-y-2.5">
        <FileChangeBody changes={model.changes} />
        {isFailed && (model.displayResult ?? model.displayOutput) !== undefined ? (
          <LegacyPayload label="Error" value={model.displayResult ?? model.displayOutput} destructive />
        ) : null}
      </div>
    );
  }
  const outputText = model.displayOutput !== undefined ? unwrapLegacyErrorText(model.displayOutput) : '';
  const resultText = model.displayResult !== undefined ? unwrapLegacyErrorText(model.displayResult) : '';
  const hideDuplicateOutput = isFailed && outputText !== '' && resultText !== '' && outputText === resultText;
  return (
    <>
      <LegacyPayload label="input" value={model.displayInput} />
      {!hideDuplicateOutput ? (
        <LegacyPayload
          label="output"
          value={model.displayOutput}
          destructive={isFailed && resultText === ''}
        />
      ) : null}
      <LegacyPayload
        label={isFailed ? 'Error' : 'result'}
        value={model.displayResult}
        destructive={isFailed}
      />
    </>
  );
}
