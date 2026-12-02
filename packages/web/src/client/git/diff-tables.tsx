import { ArrowLeft, At, CaretDown, CaretUp, Check, Columns, TextAlignLeft } from '@phosphor-icons/react';
import type { MouseEvent as ReactMouseEvent, ReactNode, PointerEvent as ReactPointerEvent } from 'react';
import { Badge } from '@/components/ui/badge.tsx';
import { Button } from '@/components/ui/button.tsx';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu.tsx';
import { cn } from '@/lib/utils.ts';
import { DiffStats, tokenizeCodeLine } from '@/transcript/code-highlight.tsx';
import type { GitPanelFileRow, GitPanelViewMode } from '../../shared/git-types.ts';
import { gitFileName, gitPanelFileBadge, gitToneBadgeVariant } from './git-panel-view.ts';
import { changedSpanBetween, type GitDiffRow, type SplitDiffPair } from './patch-parser.ts';

function renderDiffTextWithHighlight(
  text: string,
  language: string,
  highlightRange?: { start: number; end: number } | null,
  kind?: GitDiffRow['kind'],
): ReactNode {
  if (!highlightRange || highlightRange.end <= highlightRange.start) {
    return text === '' ? ' ' : tokenizeCodeLine(text, language);
  }
  const before = text.slice(0, highlightRange.start);
  const changed = text.slice(highlightRange.start, highlightRange.end);
  const after = text.slice(highlightRange.end);
  const highlightCls =
    kind === 'added'
      ? 'rounded-[2px] bg-positive/30 text-foreground'
      : 'rounded-[2px] bg-destructive/30 text-foreground';
  return (
    <>
      {before !== '' ? tokenizeCodeLine(before, language) : null}
      <span className={highlightCls}>{changed}</span>
      {after !== '' ? tokenizeCodeLine(after, language) : null}
    </>
  );
}

interface DiffLineHandlers {
  readonly onRowPress: (rowKey: string, event: ReactPointerEvent<HTMLElement>) => void;
  readonly onRowEnter: (rowKey: string, event: ReactPointerEvent<HTMLElement>) => void;
  readonly onRowClick: (rowKey: string, event: ReactMouseEvent<HTMLElement>) => void;
}

interface DiffLineButtonProps extends DiffLineHandlers {
  readonly row: GitDiffRow;
  readonly lineNumber: number | null;
  readonly language: string;
  readonly wrap: boolean;
  readonly selected: boolean;
  readonly wordSpan: { start: number; end: number } | null | undefined;
  readonly variant: 'unified' | 'split';
}

function DiffLineButton({
  row,
  lineNumber,
  language,
  wrap,
  selected,
  wordSpan,
  variant,
  onRowPress,
  onRowEnter,
  onRowClick,
}: DiffLineButtonProps) {
  const isAdd = row.kind === 'added';
  const isRemove = row.kind === 'removed';
  const rowToneCls = selected
    ? 'bg-info-soft hover:bg-info-soft'
    : isAdd
      ? 'bg-diff-add-bg hover:bg-diff-add-bg'
      : isRemove
        ? 'bg-diff-remove-bg hover:bg-diff-remove-bg'
        : 'hover:bg-accent/40';
  const markerCls = isAdd
    ? 'text-positive'
    : isRemove
      ? 'text-destructive'
      : variant === 'unified'
        ? 'text-muted-foreground/50'
        : 'text-muted-foreground/40';

  return (
    <Button
      type="button"
      variant="ghost"
      size="xs"
      aria-pressed={selected}
      onPointerDown={(event) => onRowPress(row.key, event)}
      onPointerEnter={(event) => onRowEnter(row.key, event)}
      onMouseDown={(event) => {
        if (event.button === 0) event.preventDefault();
      }}
      onClick={(event) => onRowClick(row.key, event)}
      className={cn(
        'flex h-auto min-h-0 touch-or-compact:min-h-0 w-full items-stretch justify-start gap-0 rounded-none px-0 py-0 text-left font-mono text-ui-xs font-normal leading-5 whitespace-normal select-none',
        rowToneCls,
      )}
      data-ui={variant === 'unified' ? 'git-panel-diff-row' : undefined}
      data-selected={variant === 'unified' && selected ? 'true' : undefined}
    >
      <span
        data-ui={variant === 'unified' ? 'git-diff-line-num' : undefined}
        className="w-10 shrink-0 self-stretch border-r border-border/40 pr-2 text-right text-[10px] leading-5 tabular-nums text-muted-foreground/75"
      >
        {lineNumber ?? '\u00a0'}
      </span>
      <span
        className={cn(
          variant === 'unified' ? 'w-5' : 'w-4',
          'shrink-0 self-stretch text-center font-semibold leading-5',
          markerCls,
        )}
      >
        {row.marker}
      </span>
      <span
        className={cn(
          'min-w-0 flex-1 leading-5 text-foreground',
          variant === 'unified' ? 'pr-3' : 'pr-2',
          wrap ? 'whitespace-pre-wrap break-words' : 'whitespace-pre',
        )}
      >
        {renderDiffTextWithHighlight(row.text, language, wordSpan, row.kind)}
      </span>
    </Button>
  );
}

interface UnifiedDiffTableProps extends DiffLineHandlers {
  readonly rows: readonly GitDiffRow[];
  readonly selectedRows: ReadonlySet<string>;
  readonly wordHighlightByKey: ReadonlyMap<string, { start: number; end: number }>;
  readonly language: string;
  readonly wrap: boolean;
}

export function UnifiedDiffTable({
  rows,
  selectedRows,
  wordHighlightByKey,
  language,
  wrap,
  onRowPress,
  onRowEnter,
  onRowClick,
}: UnifiedDiffTableProps) {
  return (
    <div className={cn('font-mono text-ui-xs leading-5', wrap ? 'w-full' : 'min-w-max')}>
      {rows.map((row) => {
        const lineNumber =
          row.kind === 'removed' ? (row.oldLine ?? row.newLine) : (row.newLine ?? row.oldLine);
        return (
          <DiffLineButton
            key={row.key}
            row={row}
            lineNumber={lineNumber}
            language={language}
            wrap={wrap}
            selected={selectedRows.has(row.key)}
            wordSpan={wordHighlightByKey.get(row.key)}
            variant="unified"
            onRowPress={onRowPress}
            onRowEnter={onRowEnter}
            onRowClick={onRowClick}
          />
        );
      })}
    </div>
  );
}

interface SplitDiffTableProps extends DiffLineHandlers {
  readonly pairs: readonly SplitDiffPair[];
  readonly selectedRows: ReadonlySet<string>;
  readonly language: string;
  readonly wrap: boolean;
}

export function SplitDiffTable({
  pairs,
  selectedRows,
  language,
  wrap,
  onRowPress,
  onRowEnter,
  onRowClick,
}: SplitDiffTableProps) {
  return (
    <div className="divide-y divide-border/20 font-mono text-ui-xs leading-5">
      {pairs.map((pair) => {
        const left = pair.left;
        const right = pair.right;
        const wordSpan =
          left?.kind === 'removed' && right?.kind === 'added'
            ? changedSpanBetween(left.text, right.text)
            : null;
        return (
          <div key={pair.key} className="grid grid-cols-2 divide-x divide-border/50">
            {left === null ? (
              <div className="bg-muted/20" />
            ) : (
              <DiffLineButton
                row={left}
                lineNumber={left.oldLine}
                language={language}
                wrap={wrap}
                selected={selectedRows.has(left.key)}
                wordSpan={wordSpan ? { start: wordSpan.aStart, end: wordSpan.aEnd } : null}
                variant="split"
                onRowPress={onRowPress}
                onRowEnter={onRowEnter}
                onRowClick={onRowClick}
              />
            )}
            {right === null ? (
              <div className="bg-muted/20" />
            ) : (
              <DiffLineButton
                row={right}
                lineNumber={right.newLine}
                language={language}
                wrap={wrap}
                selected={selectedRows.has(right.key)}
                wordSpan={wordSpan ? { start: wordSpan.bStart, end: wordSpan.bEnd } : null}
                variant="split"
                onRowPress={onRowPress}
                onRowEnter={onRowEnter}
                onRowClick={onRowClick}
              />
            )}
          </div>
        );
      })}
    </div>
  );
}

interface GitDiffHeaderProps {
  readonly file: GitPanelFileRow;
  readonly showBack: boolean;
  readonly wide: boolean;
  readonly wrap: boolean;
  readonly viewMode: GitPanelViewMode;
  readonly hasPrev: boolean;
  readonly hasNext: boolean;
  readonly onBack: () => void;
  readonly onPrev: () => void;
  readonly onNext: () => void;
  readonly onMentionWholeFile: () => void;
  readonly onToggleWrap: () => void;
  readonly onChangeViewMode: (mode: GitPanelViewMode) => void;
}

export function GitDiffHeader({
  file,
  showBack,
  wide,
  wrap,
  viewMode,
  hasPrev,
  hasNext,
  onBack,
  onPrev,
  onNext,
  onMentionWholeFile,
  onToggleWrap,
  onChangeViewMode,
}: GitDiffHeaderProps) {
  const badge = gitPanelFileBadge(file);
  return (
    <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border bg-card/60 px-3 py-2">
      <div className="flex min-w-0 flex-1 items-center gap-1.5 sm:gap-2">
        {showBack ? (
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label="Back to changed files"
            className="shrink-0 touch-or-compact:min-h-8 touch-or-compact:min-w-8"
            onClick={onBack}
          >
            <ArrowLeft size={15} aria-hidden="true" />
          </Button>
        ) : null}
        <Badge
          variant={gitToneBadgeVariant(badge.tone)}
          size="sm"
          className="hidden compact:inline-flex shrink-0"
        >
          {badge.label}
        </Badge>
        <div className="min-w-0 flex-1">
          <div className="truncate text-ui-sm font-semibold text-foreground" title={file.path}>
            {gitFileName(file.path)}
          </div>
          <div className="flex items-center gap-2 font-mono text-ui-2xs text-muted-foreground">
            <span className="truncate" title={file.path}>
              {file.oldPath ? `${file.oldPath} → ${file.path}` : file.path}
            </span>
            <DiffStats added={file.additions} removed={file.deletions} />
          </div>
        </div>
      </div>

      <div className="flex shrink-0 items-center gap-1.5">
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              variant="outline"
              size="xs"
              aria-label="Diff options"
              data-ui="git-diff-options"
              className="gap-1 touch-or-compact:min-h-8"
            >
              <span>Options</span>
              <CaretDown size={10} aria-hidden="true" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-52">
            <DropdownMenuItem onSelect={onMentionWholeFile}>
              <At size={14} className="shrink-0 text-muted-foreground" aria-hidden="true" />
              <span>Mention file in prompt</span>
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={onToggleWrap}>
              <TextAlignLeft size={14} className="shrink-0 text-muted-foreground" aria-hidden="true" />
              <span className="flex-1">Wrap lines</span>
              {wrap ? <Check size={13} className="text-primary" aria-hidden="true" /> : null}
            </DropdownMenuItem>
            {wide ? (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuItem onSelect={() => onChangeViewMode('unified')}>
                  <Columns size={14} className="shrink-0 text-muted-foreground" aria-hidden="true" />
                  <span className="flex-1">Unified diff</span>
                  {viewMode === 'unified' ? (
                    <Check size={13} className="text-primary" aria-hidden="true" />
                  ) : null}
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => onChangeViewMode('split')}>
                  <Columns size={14} className="shrink-0 text-muted-foreground" aria-hidden="true" />
                  <span className="flex-1">Split diff</span>
                  {viewMode === 'split' ? (
                    <Check size={13} className="text-primary" aria-hidden="true" />
                  ) : null}
                </DropdownMenuItem>
              </>
            ) : null}
          </DropdownMenuContent>
        </DropdownMenu>
        <div className="flex items-center gap-0.5 border-l border-border/70 pl-1.5">
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            disabled={!hasPrev}
            aria-label="Previous changed file"
            title="Previous changed file"
            className="touch-or-compact:min-h-8 touch-or-compact:min-w-8"
            onClick={onPrev}
          >
            <CaretUp size={13} aria-hidden="true" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            disabled={!hasNext}
            aria-label="Next changed file"
            title="Next changed file"
            className="touch-or-compact:min-h-8 touch-or-compact:min-w-8"
            onClick={onNext}
          >
            <CaretDown size={13} aria-hidden="true" />
          </Button>
        </div>
      </div>
    </div>
  );
}
