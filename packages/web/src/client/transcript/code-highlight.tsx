import { CopyButton } from '@dirijen/web-sdk/ui';
import { cn } from '@dirijen/web-sdk/ui/utils';
import { Fragment, type ReactNode } from 'react';
import { highlightEngine } from '@/lib/engines/highlight.ts';
import { splitTextLines } from '@/lib/text-lines.ts';
import type { DiffLine, FileChangeEntry } from './file-change-parser.ts';

/** Skip per-token regex syntax highlighting on ultra-long lines (e.g. minified JSON). */
export const MAX_HIGHLIGHT_LINE_CHARS = 2_000;

/**
 * Cap synchronously rendered rows in a code/diff surface. Beyond this the
 * main thread would tokenize and lay out thousands of DOM rows in one frame;
 * the tail is summarized in a single affordance row instead (full content
 * remains available via the surface's copy button).
 */
export const MAX_RENDERED_CODE_LINES = 1_500;

function MoreLinesRow({ hidden }: { hidden: number }) {
  return (
    <div className="py-0.5 pr-16 pl-2.5 text-ui-xs text-muted-foreground select-none">{`…${hidden} more lines`}</div>
  );
}

/** Tokenize a single line of source code into pure React spans using theme tokens. */
export function tokenizeCodeLine(line: string, language: string): ReactNode[] {
  if (line === '') return [' '];
  if (line.length > MAX_HIGHLIGHT_LINE_CHARS) return [line];

  const tokens = highlightEngine.tokenizeLine(line, language);
  return tokens.map((token, index) => {
    const key = `t${index}`;
    const cls = highlightEngine.classNameFor(token.kind, language);
    return cls !== '' ? (
      <span key={key} className={cls}>
        {token.text}
      </span>
    ) : (
      <Fragment key={key}>{token.text}</Fragment>
    );
  });
}

export function DiffStats({ added, removed }: { added: number; removed: number }) {
  if (added === 0 && removed === 0) return null;
  return (
    <span className="inline-flex shrink-0 items-center gap-1.5 type-identifier">
      {added > 0 ? <span className="text-positive">{`+${added}`}</span> : null}
      {removed > 0 ? <span className="text-destructive">{`-${removed}`}</span> : null}
    </span>
  );
}

/** Highlighted unified/edit diff rows with +/- backgrounds, line numbers, and token colors. */
const DIFF_FILE_HEADER = /^(--- |\+\+\+ |diff --git |index [0-9a-f])/;

export function DiffLinesView({
  lines,
  language,
  maxHeightClass = 'max-h-80',
}: {
  lines: readonly DiffLine[];
  language: string;
  maxHeightClass?: string | undefined;
}) {
  // `---`/`+++` and git's file lines only repeat the name shown above the diff.
  const allRows = lines
    .filter((line) => line.kind !== 'meta' || !DIFF_FILE_HEADER.test(line.text))
    .map((line, seq) => ({ ...line, rowKey: `${line.kind}-${seq + 1}` }));
  const hasLineNumbers = allRows.some((line) => line.oldLine !== undefined || line.newLine !== undefined);
  const rows = allRows.slice(0, MAX_RENDERED_CODE_LINES);
  const hiddenLines = Math.max(0, allRows.length - rows.length);
  return (
    <div
      data-scrollable-x="true"
      data-no-swipe="true"
      className={cn(
        'overflow-auto overscroll-x-contain bg-code',
        'type-code',
        'rounded-md border border-border',
        maxHeightClass,
      )}
    >
      <div className="min-w-max">
        {rows.map((line) => {
          if (line.kind === 'hunk') {
            return (
              <div
                key={line.rowKey}
                className="border-y border-border-subtle bg-muted/60 py-0.5 pr-16 pl-2.5 text-ui-xs text-info select-none first:border-t-0"
              >
                {line.text}
              </div>
            );
          }
          if (line.kind === 'meta') {
            return (
              <div
                key={line.rowKey}
                className="py-0.5 pr-16 pl-2.5 text-ui-xs text-muted-foreground select-none"
              >
                {line.text}
              </div>
            );
          }

          const isAdd = line.kind === 'add';
          const isRemove = line.kind === 'remove';
          const marker = isAdd ? '+' : isRemove ? '-' : ' ';
          const lineNumber = isRemove ? (line.oldLine ?? line.newLine) : (line.newLine ?? line.oldLine);

          return (
            <div
              key={line.rowKey}
              data-diff-kind={line.kind}
              className={cn(
                'flex items-stretch px-2',
                isAdd && 'bg-diff-add-bg',
                isRemove && 'bg-diff-remove-bg',
              )}
            >
              {hasLineNumbers ? (
                <span className="w-9 shrink-0 border-r border-border-subtle pr-2 text-right type-code tabular-nums text-subtle-foreground select-none">
                  {lineNumber ?? ''}
                </span>
              ) : null}
              <span
                className={cn(
                  'w-5 shrink-0 text-center select-none',
                  'type-code',
                  isAdd && 'text-positive',
                  isRemove && 'text-destructive',
                  !isAdd && !isRemove && 'text-subtle-foreground',
                )}
              >
                {marker}
              </span>
              <span className="whitespace-pre pr-16 type-code text-foreground">
                {tokenizeCodeLine(line.text, language)}
              </span>
            </div>
          );
        })}
        {hiddenLines > 0 ? <MoreLinesRow hidden={hiddenLines} /> : null}
      </div>
    </div>
  );
}

/** Line-numbered syntax-highlighted code surface for Write/Create tool calls. */
export function CodeWriteView({
  content,
  language,
  maxHeightClass = 'max-h-80',
}: {
  content: string;
  language: string;
  maxHeightClass?: string | undefined;
}) {
  const lines = splitTextLines(content);
  const hiddenLines = Math.max(0, lines.length - MAX_RENDERED_CODE_LINES);
  const rows = lines.slice(0, MAX_RENDERED_CODE_LINES).map((text, pos) => ({ lineNumber: pos + 1, text }));

  return (
    <div
      data-slot="code-write-view"
      data-scrollable-x="true"
      data-no-swipe="true"
      className={cn(
        'overflow-auto overscroll-x-contain bg-code',
        'type-code',
        'rounded-md border border-border',
        maxHeightClass,
      )}
    >
      <div className="min-w-max py-1">
        {rows.map((row) => (
          <div key={row.lineNumber} className="flex items-stretch bg-diff-add-bg/45 px-2">
            <span className="w-9 shrink-0 border-r border-border-subtle pr-2 text-right type-code tabular-nums text-subtle-foreground select-none">
              {row.lineNumber}
            </span>
            <span className="whitespace-pre pr-16 pl-2.5 type-code text-foreground">
              {tokenizeCodeLine(row.text, language)}
            </span>
          </div>
        ))}
        {hiddenLines > 0 ? <MoreLinesRow hidden={hiddenLines} /> : null}
      </div>
    </div>
  );
}

export function FileChangeSurface({
  entry,
  showHeader = true,
}: {
  entry: FileChangeEntry;
  showHeader?: boolean | undefined;
}) {
  const copyPayload =
    entry.content ??
    (entry.diffLines
      ? entry.diffLines
          .map((l) =>
            l.kind === 'add'
              ? `+${l.text}`
              : l.kind === 'remove'
                ? `-${l.text}`
                : l.kind === 'context'
                  ? ` ${l.text}`
                  : l.text,
          )
          .join('\n')
      : '');

  return (
    <figure aria-label={`Changes to ${entry.path}`} className="space-y-1.5" data-file-change={entry.mode}>
      {showHeader ? (
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            <span className="truncate type-identifier text-foreground" title={entry.path}>
              {entry.path}
            </span>
            <DiffStats added={entry.addedLines} removed={entry.removedLines} />
          </div>
          {copyPayload !== '' ? (
            <CopyButton
              text={copyPayload}
              label={entry.mode === 'write' ? 'Copy file content' : 'Copy diff'}
            />
          ) : null}
        </div>
      ) : null}

      <div className="relative">
        {showHeader || copyPayload === '' ? null : (
          // One file: the card already names it, so only the copy button floats over the code.
          <div className="absolute top-1 right-1 z-10 rounded-md bg-code">
            <CopyButton
              text={copyPayload}
              label={entry.mode === 'write' ? 'Copy file content' : 'Copy diff'}
              iconOnly
            />
          </div>
        )}
        {entry.mode === 'write' && entry.content !== undefined ? (
          <CodeWriteView content={entry.content} language={entry.language} />
        ) : entry.diffLines && entry.diffLines.length > 0 ? (
          <DiffLinesView lines={entry.diffLines} language={entry.language} />
        ) : null}
      </div>
    </figure>
  );
}
