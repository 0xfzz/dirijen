import type { GitPanelFileRow, GitPanelViewMode } from '@dirijen/web-sdk';
import {
  Badge,
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  defineSurface,
  IconButton,
  PanelHeaderBar,
  Separator,
} from '@dirijen/web-sdk/ui';
import { cn } from '@dirijen/web-sdk/ui/utils';
import {
  ArrowLeft,
  ArrowSquareOut,
  At,
  CaretDown,
  CaretUp,
  Check,
  Columns,
  SidebarSimple,
  SlidersHorizontal,
  TextAlignLeft,
} from '@phosphor-icons/react';
import {
  Fragment,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
  type PointerEvent as ReactPointerEvent,
  useRef,
  useState,
} from 'react';
import { formatMiddlePath } from '@/lib/path-format.ts';
import { DiffStats, tokenizeCodeLine } from '@/transcript/code-highlight.tsx';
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
      ? 'rounded-sm bg-positive/30 text-foreground'
      : 'rounded-sm bg-destructive/30 text-foreground';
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
  const markerCls = isAdd ? 'text-positive' : isRemove ? 'text-destructive' : 'text-subtle-foreground';

  return (
    <div
      className={cn(
        `flex h-auto min-h-0 w-full items-stretch justify-start gap-0 text-left type-code whitespace-normal`,
        variant === 'split' && 'min-w-0 overflow-hidden',
        rowToneCls,
      )}
      data-ui={variant === 'unified' ? 'git-panel-diff-row' : undefined}
      data-selected={variant === 'unified' && selected ? 'true' : undefined}
    >
      <Button
        type="button"
        variant="ghost"
        size="xs"
        aria-pressed={selected}
        aria-label={lineNumber !== null ? `Select diff line ${lineNumber}` : 'Select diff line'}
        data-ui={variant === 'unified' ? 'git-diff-line-num' : undefined}
        onPointerDown={(event) => onRowPress(row.key, event)}
        onPointerEnter={(event) => onRowEnter(row.key, event)}
        onMouseDown={(event) => {
          if (event.button === 0) event.preventDefault();
        }}
        onClick={(event) => onRowClick(row.key, event)}
        className="h-auto min-h-0 w-10 shrink-0 justify-end rounded-none self-stretch border-r border-border-subtle px-0 py-0 pr-2 text-right type-code tabular-nums text-subtle-foreground select-none hover:bg-accent/50 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-brand/80 coarse:before:-inset-y-0 coarse:before:inset-x-0 touch-or-compact:w-11 touch-or-compact:py-0.5"
      >
        {lineNumber ?? '\u00a0'}
      </Button>
      <span
        className={cn(
          variant === 'unified' ? 'w-5' : 'w-4',
          `shrink-0 self-stretch text-center type-code select-none`,
          markerCls,
        )}
      >
        {row.marker}
      </span>
      <span
        className={cn(
          `min-w-0 flex-1 type-code text-foreground select-text`,
          variant === 'unified' ? 'pr-3' : 'pr-2',
          wrap
            ? 'whitespace-pre-wrap break-words'
            : variant === 'split'
              ? 'whitespace-pre'
              : 'whitespace-pre',
        )}
      >
        {renderDiffTextWithHighlight(row.text, language, wordSpan, row.kind)}
      </span>
    </div>
  );
}

/** Content attached under a diff row, such as review comments. */
type RenderAfterRow = (rowKey: string) => ReactNode;

interface UnifiedDiffTableProps extends DiffLineHandlers {
  readonly renderAfterRow?: RenderAfterRow | undefined;
  readonly rows: readonly GitDiffRow[];
  readonly selectedRows: ReadonlySet<string>;
  readonly wordHighlightByKey: ReadonlyMap<string, { start: number; end: number }>;
  readonly language: string;
  readonly wrap: boolean;
}

export const UnifiedDiffTable = defineSurface('git.unifiedDiff', UnifiedDiffTableView);

function UnifiedDiffTableView({
  rows,
  selectedRows,
  wordHighlightByKey,
  language,
  wrap,
  onRowPress,
  onRowEnter,
  onRowClick,
  renderAfterRow,
}: UnifiedDiffTableProps) {
  return (
    <div data-no-swipe="true" className={cn(`type-code`, wrap ? 'w-full' : 'min-w-max')}>
      {rows.map((row) => {
        const lineNumber =
          row.kind === 'removed' ? (row.oldLine ?? row.newLine) : (row.newLine ?? row.oldLine);
        return (
          <Fragment key={row.key}>
            <DiffLineButton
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
            {renderAfterRow?.(row.key)}
          </Fragment>
        );
      })}
    </div>
  );
}

interface SplitDiffTableProps extends DiffLineHandlers {
  readonly renderAfterRow?: RenderAfterRow | undefined;
  readonly pairs: readonly SplitDiffPair[];
  readonly selectedRows: ReadonlySet<string>;
  readonly language: string;
  readonly wrap: boolean;
}

export const SplitDiffTable = defineSurface('git.splitDiff', SplitDiffTableView);

function SplitDiffTableView({
  pairs,
  selectedRows,
  language,
  wrap,
  onRowPress,
  onRowEnter,
  onRowClick,
  renderAfterRow,
}: SplitDiffTableProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [splitRatio, setSplitRatio] = useState(50);

  const startResize = (event: ReactPointerEvent<HTMLDivElement>): void => {
    const container = containerRef.current;
    if (!container) return;
    event.preventDefault();
    const target = event.currentTarget;
    target.setPointerCapture(event.pointerId);
    const rect = container.getBoundingClientRect();
    if (rect.width <= 0) return;

    const updateRatio = (clientX: number) => {
      const pct = ((clientX - rect.left) / rect.width) * 100;
      setSplitRatio(Math.max(25, Math.min(75, Math.round(pct * 10) / 10)));
    };

    const onMove = (moveEvent: PointerEvent) => updateRatio(moveEvent.clientX);
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp, { once: true });
  };

  // The handle centres on the split line; deriving it here keeps the handle free of inline `left`.
  const gridStyle = {
    ['--diff-split-ratio' as string]: `${splitRatio}%`,
    ['--diff-split-handle-left' as string]: `calc(var(--diff-split-ratio, 50%) - 6px)`,
  };

  return (
    <div
      ref={containerRef}
      data-no-swipe="true"
      style={gridStyle}
      className="divide-y divide-border-subtle type-code"
    >
      <div className="relative grid grid-cols-[minmax(0,var(--diff-split-ratio,50%))_minmax(0,calc(100%-var(--diff-split-ratio,50%)))] divide-x divide-border-subtle border-b border-border bg-muted/35 type-caption text-muted-foreground select-none">
        <div className="truncate px-2.5 py-1">Original</div>
        <div className="truncate px-2.5 py-1">Modified</div>
        <Separator
          orientation="vertical"
          aria-label="Resize split diff columns"
          aria-valuemin={25}
          aria-valuemax={75}
          aria-valuenow={Math.round(splitRatio)}
          title="Drag to resize columns · Double-click to reset 50/50"
          data-ui="split-diff-resizer"
          tabIndex={0}
          onPointerDown={startResize}
          onDoubleClick={() => setSplitRatio(50)}
          onKeyDown={(e) => {
            if (e.key === 'ArrowLeft') {
              e.preventDefault();
              setSplitRatio((prev) => Math.max(25, prev - (e.shiftKey ? 10 : 2)));
            } else if (e.key === 'ArrowRight') {
              e.preventDefault();
              setSplitRatio((prev) => Math.min(75, prev + (e.shiftKey ? 10 : 2)));
            } else if (e.key === 'Home') {
              e.preventDefault();
              setSplitRatio(50);
            }
          }}
          className="absolute left-(--diff-split-handle-left) inset-y-0 z-10 m-0 flex h-full w-3 cursor-col-resize items-center justify-center border-0 bg-transparent hover:bg-brand/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/80 after:h-3.5 after:w-0.5 after:rounded-full after:bg-border after:content-['']"
        />
      </div>
      {pairs.map((pair) => {
        const left = pair.left;
        const right = pair.right;
        const wordSpan =
          left?.kind === 'removed' && right?.kind === 'added'
            ? changedSpanBetween(left.text, right.text)
            : null;
        return (
          <Fragment key={pair.key}>
            <div className="grid grid-cols-[minmax(0,var(--diff-split-ratio,50%))_minmax(0,calc(100%-var(--diff-split-ratio,50%)))] divide-x divide-border-subtle">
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
            {left === null || left === right ? null : renderAfterRow?.(left.key)}
            {right === null ? null : renderAfterRow?.(right.key)}
          </Fragment>
        );
      })}
    </div>
  );
}

interface GitDiffHeaderProps {
  readonly file: GitPanelFileRow;
  readonly showBack: boolean;
  readonly showRailToggle?: boolean | undefined;
  readonly railCollapsed?: boolean | undefined;
  readonly onToggleRail?: (() => void) | undefined;
  readonly wide: boolean;
  readonly wrap: boolean;
  readonly viewMode: GitPanelViewMode;
  readonly hasPrev: boolean;
  readonly hasNext: boolean;
  readonly onBack: () => void;
  readonly onPrev: () => void;
  readonly onNext: () => void;
  readonly onMentionWholeFile: () => void;
  /** `false` when another bar already offers Mention for this file. */
  readonly showMention?: boolean | undefined;
  /** `false` on compact where the bottom bar carries Prev/Next file navigation. */
  readonly showHeaderNav?: boolean | undefined;
  readonly onOpenFullFile?: (() => void) | undefined;
  readonly onToggleWrap: () => void;
  readonly onChangeViewMode: (mode: GitPanelViewMode) => void;
}

function GitDiffHeaderNav({
  hasPrev,
  hasNext,
  onPrev,
  onNext,
}: {
  readonly hasPrev: boolean;
  readonly hasNext: boolean;
  readonly onPrev: () => void;
  readonly onNext: () => void;
}) {
  return (
    <div className="hidden items-center gap-0.5 border-l border-border pl-1.5 @[24rem]/inspector:flex">
      <IconButton
        type="button"
        variant="ghost"
        size="icon-sm"
        disabled={!hasPrev}
        label="Previous changed file"
        className="touch-or-compact:size-11"
        onClick={onPrev}
      >
        <CaretUp size={13} aria-hidden="true" />
      </IconButton>
      <IconButton
        type="button"
        variant="ghost"
        size="icon-sm"
        disabled={!hasNext}
        label="Next changed file"
        className="touch-or-compact:size-11"
        onClick={onNext}
      >
        <CaretDown size={13} aria-hidden="true" />
      </IconButton>
    </div>
  );
}

function GitDiffOptionsMenu({
  file,
  wide,
  wrap,
  viewMode,
  onMentionWholeFile,
  onOpenFullFile,
  onToggleWrap,
  onChangeViewMode,
}: {
  readonly file: GitPanelFileRow;
  readonly wide: boolean;
  readonly wrap: boolean;
  readonly viewMode: GitPanelViewMode;
  readonly onMentionWholeFile: () => void;
  readonly onOpenFullFile?: (() => void) | undefined;
  readonly onToggleWrap: () => void;
  readonly onChangeViewMode: (mode: GitPanelViewMode) => void;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="outline"
          size="xs"
          aria-label="Diff options"
          data-ui="git-diff-options"
          className="h-7 gap-1 px-2 touch-or-compact:h-11"
        >
          <SlidersHorizontal size={12} aria-hidden="true" />
          <span className="hidden @[24rem]/inspector:inline">Options</span>
          <CaretDown size={10} aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-52">
        <DropdownMenuItem onSelect={onMentionWholeFile}>
          <At size={14} className="shrink-0 text-muted-foreground" aria-hidden="true" />
          <span>Mention file in prompt</span>
        </DropdownMenuItem>
        {onOpenFullFile !== undefined && file.status !== 'D' ? (
          <DropdownMenuItem data-ui="git-diff-open-file" onSelect={onOpenFullFile}>
            <ArrowSquareOut size={14} className="shrink-0 text-muted-foreground" aria-hidden="true" />
            <span>Open full file</span>
          </DropdownMenuItem>
        ) : null}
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
              {viewMode === 'split' ? <Check size={13} className="text-primary" aria-hidden="true" /> : null}
            </DropdownMenuItem>
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export const GitDiffHeader = defineSurface('git.diffHeader', GitDiffHeaderView);

function GitDiffHeaderView({
  file,
  showBack,
  showRailToggle = false,
  railCollapsed = false,
  onToggleRail,
  wide,
  wrap,
  viewMode,
  hasPrev,
  hasNext,
  onBack,
  onPrev,
  onNext,
  onMentionWholeFile,
  showMention = true,
  showHeaderNav = true,
  onOpenFullFile,
  onToggleWrap,
  onChangeViewMode,
}: GitDiffHeaderProps) {
  const badge = gitPanelFileBadge(file);
  return (
    <PanelHeaderBar justify="between">
      <div className="flex min-w-0 flex-1 items-center gap-1.5 compact:gap-2">
        {showBack ? (
          <IconButton
            type="button"
            variant="ghost"
            size="icon-sm"
            label="Back to changed files"
            className="shrink-0 touch-or-compact:size-11"
            onClick={onBack}
          >
            <ArrowLeft size={15} aria-hidden="true" />
          </IconButton>
        ) : showRailToggle && onToggleRail ? (
          <IconButton
            type="button"
            variant="ghost"
            size="icon-sm"
            label={railCollapsed ? 'Show changed files list' : 'Hide changed files list'}
            className="shrink-0 text-muted-foreground hover:text-foreground"
            onClick={onToggleRail}
          >
            <SidebarSimple size={15} weight={railCollapsed ? 'regular' : 'fill'} aria-hidden="true" />
          </IconButton>
        ) : null}
        <Badge variant={gitToneBadgeVariant(badge.tone)} size="sm" className="inline-flex shrink-0">
          <span className="@[420px]/inspector:hidden">{badge.mark}</span>
          <span className="hidden @[420px]/inspector:inline">{badge.label}</span>
        </Badge>
        <div className="min-w-0 flex-1">
          <div className="truncate text-ui-sm font-semibold text-foreground" title={file.path}>
            {gitFileName(file.path)}
          </div>
          <div className="flex items-center gap-2 type-identifier text-muted-foreground">
            <span className="truncate" title={file.path}>
              {file.oldPath
                ? `${formatMiddlePath(file.oldPath, 24)} → ${formatMiddlePath(file.path, 24)}`
                : formatMiddlePath(file.path)}
            </span>
            <DiffStats added={file.additions} removed={file.deletions} />
          </div>
        </div>
      </div>

      <div className="flex shrink-0 items-center gap-1">
        {showMention ? (
          <Button
            type="button"
            variant="default"
            size="xs"
            data-ui="git-diff-mention"
            aria-label={`Mention ${gitFileName(file.path)} in prompt`}
            title="Mention file in prompt"
            onClick={onMentionWholeFile}
            className="h-7 shrink-0 gap-1 px-2 touch-or-compact:h-9 coarse:h-11"
          >
            <At size={12} aria-hidden="true" />
            <span className="hidden @[420px]/inspector:inline">Mention</span>
          </Button>
        ) : null}
        <GitDiffOptionsMenu
          file={file}
          wide={wide}
          wrap={wrap}
          viewMode={viewMode}
          onMentionWholeFile={onMentionWholeFile}
          onOpenFullFile={onOpenFullFile}
          onToggleWrap={onToggleWrap}
          onChangeViewMode={onChangeViewMode}
        />
        {showHeaderNav ? (
          <GitDiffHeaderNav hasPrev={hasPrev} hasNext={hasNext} onPrev={onPrev} onNext={onNext} />
        ) : null}
      </div>
    </PanelHeaderBar>
  );
}
