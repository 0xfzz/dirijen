/**
 * Renderers for declarative `ToolContent` blocks (`markdown`, `code`,
 * `checklist`, `table`) using `@dirijen/web-sdk/ui` primitives and semantic
 * tokens so any adapter can express rich structured output in pure JSON.
 */
import type { ToolChecklistItem, ToolChecklistStatus, ToolContent } from '@dirijen/web-sdk';
import { CopyButton } from '@dirijen/web-sdk/ui';
import { cn } from '@dirijen/web-sdk/ui/utils';
import { Check, Circle, CircleNotch, MinusCircle, XCircle } from '@phosphor-icons/react';
import { CodeWriteView } from '../code-highlight.tsx';
import { Markdown } from '../markdown.tsx';
import { ToolSectionLabel, withOccurrence } from './parts.tsx';

function ChecklistStatusIcon({ status }: { status: ToolChecklistStatus }) {
  switch (status) {
    case 'done':
      return <Check size={13} className="text-positive" aria-hidden="true" />;
    case 'in_progress':
      return <CircleNotch size={13} className="animate-spin text-info" aria-hidden="true" />;
    case 'failed':
      return <XCircle size={13} className="text-destructive" aria-hidden="true" />;
    case 'skipped':
      return <MinusCircle size={13} className="text-muted-foreground" aria-hidden="true" />;
    default:
      return <Circle size={13} className="text-muted-foreground/70" aria-hidden="true" />;
  }
}

function statusScreenReaderLabel(status: ToolChecklistStatus): string {
  switch (status) {
    case 'done':
      return 'Done: ';
    case 'in_progress':
      return 'In progress: ';
    case 'failed':
      return 'Failed: ';
    case 'skipped':
      return 'Skipped: ';
    default:
      return 'Pending: ';
  }
}

export function ToolChecklistBlock({
  items,
  label,
}: {
  readonly items: readonly ToolChecklistItem[];
  readonly label?: string | undefined;
}) {
  if (items.length === 0) return null;
  const done = items.filter((item) => item.status === 'done').length;
  const keyed = withOccurrence(items, (item) => `${item.status}:${item.label}`);
  return (
    <div className="min-w-0 space-y-1.5" data-block="tool-content-checklist">
      <ToolSectionLabel
        action={
          <span className="text-ui-xs text-muted-foreground tabular-nums">{`${done}/${items.length}`}</span>
        }
      >
        {label ?? 'Checklist'}
      </ToolSectionLabel>
      <ol className="space-y-1 rounded-md border border-border-subtle bg-muted/20 px-2.5 py-2">
        {keyed.map(({ key, item }) => (
          <li key={key} className="flex items-start gap-2 text-ui-sm">
            <span className="mt-0.5 flex shrink-0 items-center justify-center">
              <ChecklistStatusIcon status={item.status} />
            </span>
            <div className="min-w-0 flex-1">
              <span
                className={cn(
                  'wrap-anywhere',
                  item.status === 'done'
                    ? 'text-muted-foreground line-through'
                    : item.status === 'failed'
                      ? 'text-destructive'
                      : 'text-foreground',
                )}
              >
                <span className="sr-only">{statusScreenReaderLabel(item.status)}</span>
                {item.label}
              </span>
              {item.detail !== undefined && item.detail !== '' ? (
                <div className="type-caption text-muted-foreground wrap-anywhere">{item.detail}</div>
              ) : null}
            </div>
          </li>
        ))}
      </ol>
    </div>
  );
}

export function ToolCodeBlock({
  code,
  language,
  filename,
  label,
}: {
  readonly code: string;
  readonly language?: string | undefined;
  readonly filename?: string | undefined;
  readonly label?: string | undefined;
}) {
  const header = label ?? filename ?? language ?? 'Code';
  return (
    <div className="min-w-0 space-y-1.5" data-block="tool-content-code">
      <ToolSectionLabel action={<CopyButton text={code} label={`Copy ${header}`} />}>
        {filename !== undefined && label !== undefined ? `${label} · ${filename}` : header}
      </ToolSectionLabel>
      <CodeWriteView content={code} language={language ?? ''} maxHeightClass="max-h-72" />
    </div>
  );
}

export function ToolMarkdownBlock({
  markdown,
  label,
}: {
  readonly markdown: string;
  readonly label?: string | undefined;
}) {
  if (markdown.trim() === '') return null;
  return (
    <div className="min-w-0 space-y-1.5" data-block="tool-content-markdown">
      {label !== undefined && label !== '' ? <ToolSectionLabel>{label}</ToolSectionLabel> : null}
      <div className="rounded-md border border-border-subtle bg-muted/15 px-3 py-2">
        <Markdown text={markdown} />
      </div>
    </div>
  );
}

export function ToolTableBlock({
  columns,
  rows,
  label,
}: {
  readonly columns: readonly string[];
  readonly rows: readonly (readonly string[])[];
  readonly label?: string | undefined;
}) {
  if (columns.length === 0 && rows.length === 0) return null;
  const keyedCols = withOccurrence(columns, (col) => col);
  const keyedRows = withOccurrence(rows, (row) => row.join('\u0000'));
  return (
    <div className="min-w-0 space-y-1.5" data-block="tool-content-table">
      {label !== undefined && label !== '' ? <ToolSectionLabel>{label}</ToolSectionLabel> : null}
      <div
        data-scrollable-x="true"
        data-no-swipe="true"
        className="max-h-72 overflow-auto overscroll-x-contain rounded-md border border-border bg-code"
      >
        <table className="w-full border-collapse text-left type-dense-table">
          {keyedCols.length > 0 ? (
            <thead className="sticky top-0 bg-muted/80">
              <tr className="border-b border-border">
                {keyedCols.map(({ key, item: col }) => (
                  <th key={key} className="whitespace-nowrap px-2.5 py-1.5 font-medium text-muted-foreground">
                    {col}
                  </th>
                ))}
              </tr>
            </thead>
          ) : null}
          <tbody>
            {keyedRows.map(({ key: rowKey, item: row }) => (
              <tr key={rowKey} className="border-b border-border-subtle last:border-b-0">
                {withOccurrence(row, (cell) => cell).map(({ key: cellKey, item: cell }) => (
                  <td key={cellKey} className="px-2.5 py-1.5 type-code text-foreground align-top">
                    {cell}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/** Whether a content entry is a rich declarative block (rendered across all operations). */
export function isDeclarativeToolContent(item: ToolContent): boolean {
  return (
    item.type === 'markdown' ||
    item.type === 'code' ||
    item.type === 'checklist' ||
    item.type === 'table' ||
    (item.type === 'text' && item.label !== undefined && item.label !== '')
  );
}
