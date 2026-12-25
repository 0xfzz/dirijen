import type {
  GitPanelFileRow,
  GitPanelPatchFragment,
  GitPanelScope,
  GitPanelViewMode,
} from '@dirijen/web-sdk';
import {
  buildPromptReference,
  languageFromPath,
  MENTION_OWN_ATTRIBUTE,
  referencePath,
} from '@dirijen/web-sdk';
import { useCompactViewport } from '@dirijen/web-sdk/client/hooks/use-compact-viewport';
import { useContainerSplit } from '@dirijen/web-sdk/client/hooks/use-container-split';
import {
  Alert,
  AlertDescription,
  Badge,
  Button,
  IconButton,
  Sheet,
  SheetBody,
  SheetHeader,
  SheetTitle,
  useToast,
} from '@dirijen/web-sdk/ui';
import {
  ArrowDown,
  ArrowUp,
  At,
  CaretLeft,
  CaretRight,
  CaretUp,
  SpinnerGap,
  TextAlignLeft,
} from '@phosphor-icons/react';
import {
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  useCallback,
  useMemo,
  useRef,
  useState,
} from 'react';
import { SelectionMentionBar } from '@/files/selection-mention-bar.tsx';
import { SelectionMentionPill } from '@/files/selection-mention-pill.tsx';
import { mentionInComposer } from '@/lib/composer-mention.ts';
import { clampFloatingAnchor, type FloatingAnchor } from '@/lib/mention-anchor.ts';
import { openFileSignal } from '@/lib/shell-signals.ts';
import { useFloatingSelectionAnchor, usePointerDragEnd } from '@/lib/use-floating-selection.ts';
import { useEscapeDismiss } from '@/lib/use-selection-mention.ts';
import { INSPECTOR_SPLIT_MIN_WIDTH, isWideViewport } from '@/lib/viewport.ts';
import { GitDiffHeader, SplitDiffTable, UnifiedDiffTable } from './diff-tables.tsx';
import { gitFileName, gitPanelFileBadge, gitPanelPatchNote, gitToneBadgeVariant } from './git-panel-view.ts';
import type { ParsedHunk, ParsedPatchFile } from './patch-parser.ts';
import { useDiffExpansion } from './use-diff-expansion.ts';

interface GitDiffViewProps {
  readonly file: GitPanelFileRow;
  readonly patch: ParsedPatchFile | undefined;
  readonly fragment: GitPanelPatchFragment | undefined;
  readonly patchLoading: boolean;
  readonly scope: GitPanelScope;
  readonly cwd: string;
  readonly commitShortSha: string | null;
  readonly showBack: boolean;
  readonly showRailToggle?: boolean | undefined;
  readonly railCollapsed?: boolean | undefined;
  readonly onToggleRail?: (() => void) | undefined;
  readonly hasNext: boolean;
  readonly hasPrev: boolean;
  readonly files?: readonly GitPanelFileRow[] | undefined;
  readonly selectedIndex?: number | undefined;
  readonly onSelectFile?: ((path: string) => void) | undefined;
  readonly onBack: () => void;
  readonly onNext: () => void;
  readonly onPrev: () => void;
}

export function GitDiffView({
  file,
  patch,
  fragment,
  patchLoading,
  scope,
  cwd,
  commitShortSha,
  showBack,
  showRailToggle = false,
  railCollapsed = false,
  onToggleRail,
  hasNext,
  hasPrev,
  files = [],
  selectedIndex = -1,
  onSelectFile,
  onBack,
  onNext,
  onPrev,
}: GitDiffViewProps) {
  const toast = useToast();
  const compact = useCompactViewport();
  const { ref: diffContainerRef, wide: diffWide } = useContainerSplit(INSPECTOR_SPLIT_MIN_WIDTH);
  const canSplitDiff = !compact && diffWide;
  const scrollRef = useRef<HTMLDivElement>(null);

  const [viewMode, setViewMode] = useState<GitPanelViewMode>('unified');
  const [wrap, setWrap] = useState(true);
  const [pickerOpen, setPickerOpen] = useState(false);

  const effectiveView: GitPanelViewMode = canSplitDiff ? viewMode : 'unified';
  const language = useMemo(() => languageFromPath(file.path), [file.path]);
  const note = fragment === undefined ? '' : gitPanelPatchNote(fragment);

  const { sections, wordHighlightByKey, expand } = useDiffExpansion(
    file.path,
    patch,
    scope,
    effectiveView,
    scrollRef,
  );
  const canExpandTrailingLines = !file.untracked && file.status !== 'A' && file.status !== 'D';

  const visibleRows = useMemo(() => sections.flatMap((s) => s.allRows), [sections]);
  const rowIndexMap = useMemo(() => new Map(visibleRows.map((row, idx) => [row.key, idx])), [visibleRows]);

  const [selectedRows, setSelectedRows] = useState<ReadonlySet<string>>(new Set());
  const [rangeExtending, setRangeExtending] = useState(false);
  const [rangeAnchorIdx, setRangeAnchorIdx] = useState<number | null>(null);
  const [anchor, setAnchor] = useState<FloatingAnchor | null>(null);
  const anchorElRef = useRef<HTMLElement | null>(null);
  const dragStateRef = useRef<{ anchorIdx: number; moved: boolean } | null>(null);
  const dragEndedRef = useRef(false);

  const measureAnchor = useCallback((): void => {
    const rect = anchorElRef.current?.getBoundingClientRect();
    if (rect === undefined) return;
    setAnchor(
      clampFloatingAnchor(rect, {
        maxWidth: isWideViewport() ? 360 : 280,
        height: 52,
        bounds: scrollRef.current?.getBoundingClientRect(),
      }),
    );
  }, []);

  const placeAnchor = useCallback(
    (el: HTMLElement): void => {
      anchorElRef.current = el;
      measureAnchor();
    },
    [measureAnchor],
  );

  usePointerDragEnd(() => {
    dragEndedRef.current = dragStateRef.current?.moved === true;
    dragStateRef.current = null;
  });

  useFloatingSelectionAnchor(scrollRef, measureAnchor);

  const clearSelection = useCallback((): void => {
    setSelectedRows(new Set());
    setRangeExtending(false);
    setRangeAnchorIdx(null);
    setAnchor(null);
    anchorElRef.current = null;
  }, []);

  useEscapeDismiss(selectedRows.size > 0, clearSelection);

  const onRowPress = (rowKey: string, event: ReactPointerEvent<HTMLElement>): void => {
    if (event.button !== 0) return;
    const idx = rowIndexMap.get(rowKey) ?? 0;
    placeAnchor(event.currentTarget);
    dragEndedRef.current = false;
    dragStateRef.current = { anchorIdx: idx, moved: false };
  };

  const onRowEnter = (rowKey: string, event: ReactPointerEvent<HTMLElement>): void => {
    const current = dragStateRef.current;
    if (current === null || event.buttons !== 1) return;
    const idx = rowIndexMap.get(rowKey) ?? 0;
    if (idx !== current.anchorIdx) current.moved = true;
    const start = Math.min(current.anchorIdx, idx);
    const end = Math.max(current.anchorIdx, idx);
    setSelectedRows(new Set(visibleRows.slice(start, end + 1).map((r) => r.key)));
    placeAnchor(event.currentTarget);
  };

  const onRowClick = (rowKey: string, event: ReactMouseEvent<HTMLElement>): void => {
    const endedDrag = event.detail !== 0 && dragEndedRef.current;
    dragEndedRef.current = false;
    if (endedDrag) return;
    const clickedIdx = rowIndexMap.get(rowKey);
    if (rangeExtending && clickedIdx !== undefined) {
      const baseIdx = rangeAnchorIdx ?? clickedIdx;
      const start = Math.min(baseIdx, clickedIdx);
      const end = Math.max(baseIdx, clickedIdx);
      setSelectedRows(new Set(visibleRows.slice(start, end + 1).map((r) => r.key)));
      setRangeExtending(false);
      setRangeAnchorIdx(end);
      placeAnchor(event.currentTarget);
      return;
    }
    if (event.shiftKey && selectedRows.size > 0) {
      const selectedIndices = visibleRows
        .map((r, i) => (selectedRows.has(r.key) ? i : -1))
        .filter((i) => i >= 0);
      if (clickedIdx !== undefined && selectedIndices.length > 0) {
        const firstIdx = selectedIndices[0] as number;
        const start = Math.min(firstIdx, clickedIdx);
        const end = Math.max(firstIdx, clickedIdx);
        setSelectedRows(new Set(visibleRows.slice(start, end + 1).map((r) => r.key)));
        setRangeAnchorIdx(firstIdx);
        placeAnchor(event.currentTarget);
        return;
      }
    }
    setSelectedRows((prev) => {
      const next = new Set(prev);
      if (next.has(rowKey)) next.delete(rowKey);
      else next.add(rowKey);
      return next;
    });
    if (clickedIdx !== undefined) setRangeAnchorIdx(clickedIdx);
    placeAnchor(event.currentTarget);
  };

  const selectedText = useMemo(() => {
    if (selectedRows.size === 0) return '';
    return visibleRows
      .filter((row) => selectedRows.has(row.key))
      .map((row) => `${row.marker}${row.text}`)
      .join('\n');
  }, [selectedRows, visibleRows]);

  const mentionHunk = (hunk: ParsedHunk): void => {
    const start = hunk.additionStart;
    const end = Math.max(start, hunk.additionStart + Math.max(1, hunk.additionCount) - 1);
    const context = commitShortSha !== null ? `commit ${commitShortSha}` : undefined;
    const ref = buildPromptReference({
      kind: 'git-diff',
      id: `git:${commitShortSha ?? 'working'}:${file.path}:hunk-${hunk.index}`,
      label: referencePath(cwd, file.path),
      name: `${gitFileName(file.path)}:${start}-${end}`,
      range: { start, end },
      context,
      text: hunk.rows.map((row) => `${row.marker}${row.text}`).join('\n'),
    });
    if (ref === null) return;
    mentionInComposer(ref);
    toast.push(`Added ${gitFileName(file.path)}:${start}-${end} to prompt`, 'info');
  };

  const mentionReference = useMemo(() => {
    if (selectedRows.size === 0) return null;
    const quoted = visibleRows.filter((row) => selectedRows.has(row.key));
    const numbers = quoted
      .flatMap((row) => [row.oldLine, row.newLine])
      .filter((value): value is number => value !== null);
    if (quoted.length === 0 || numbers.length === 0) return null;
    const start = Math.min(...numbers);
    const end = Math.max(...numbers);
    const context = commitShortSha !== null ? `commit ${commitShortSha}` : undefined;
    return buildPromptReference({
      kind: 'git-diff',
      id: `git:${commitShortSha ?? 'working'}:${file.path}:${start}-${end}`,
      label: referencePath(cwd, file.path),
      name:
        start === end ? `${gitFileName(file.path)}:${start}` : `${gitFileName(file.path)}:${start}-${end}`,
      range: { start, end },
      context,
      text: quoted.map((row) => `${row.marker}${row.text}`).join('\n'),
    });
  }, [commitShortSha, cwd, file.path, selectedRows, visibleRows]);

  const mentionWholeFile = (): void => {
    const context = commitShortSha !== null ? `commit ${commitShortSha}` : undefined;
    const ref = buildPromptReference({
      kind: 'git-diff',
      label: referencePath(cwd, file.path),
      name: gitFileName(file.path),
      token: `@${file.path}`,
      context,
    });
    if (ref === null) return;
    mentionInComposer(ref);
    toast.push(`Added ${gitFileName(file.path)} to prompt`, 'info');
  };

  return (
    <div
      ref={diffContainerRef}
      className="flex h-full min-h-0 min-w-0 flex-1 flex-col bg-background"
      data-ui="git-diff-view"
      {...{ [MENTION_OWN_ATTRIBUTE]: '' }}
    >
      <GitDiffHeader
        file={file}
        showBack={showBack}
        showRailToggle={showRailToggle}
        railCollapsed={railCollapsed}
        onToggleRail={onToggleRail}
        wide={canSplitDiff}
        wrap={wrap}
        viewMode={viewMode}
        hasPrev={hasPrev}
        hasNext={hasNext}
        onBack={onBack}
        onPrev={onPrev}
        onNext={onNext}
        onMentionWholeFile={mentionWholeFile}
        onOpenFullFile={() => openFileSignal.request({ sessionId: scope.sessionId, path: file.path })}
        onToggleWrap={() => setWrap((prev) => !prev)}
        onChangeViewMode={setViewMode}
      />

      <div
        ref={scrollRef}
        data-no-swipe="true"
        className="min-h-0 flex-1 overflow-auto overscroll-x-contain bg-code px-3 py-3"
        data-ui="git-diff-scroll"
      >
        {note !== '' ? (
          <Alert variant="warning" className="mb-3">
            <AlertDescription className="text-ui-xs">{note}</AlertDescription>
          </Alert>
        ) : null}

        {patch === undefined || patch.hunks.length === 0 ? (
          patchLoading ? (
            <div className="flex items-center justify-center gap-2 py-10 text-ui-xs text-muted-foreground">
              <SpinnerGap size={14} className="animate-spin" aria-hidden="true" />
              <span>Loading diff…</span>
            </div>
          ) : note === '' ? (
            <div className="py-10 text-center text-ui-sm text-muted-foreground">
              No diff hunks available for this file.
            </div>
          ) : null
        ) : (
          <div className="space-y-3">
            <div className="text-ui-xs text-subtle-foreground">
              {compact
                ? 'Tap line numbers to select lines, or swipe text to read and copy.'
                : 'Click or drag line numbers to mention a range in your prompt.'}
            </div>

            <section className="overflow-hidden rounded-lg border border-border bg-background shadow-elev-1">
              {sections.map(
                ({
                  hunk,
                  prevHunkIndex,
                  isFirst,
                  isLast,
                  remainingBefore,
                  remainingAfter,
                  allRows,
                  splitPairs,
                }) => (
                  <div key={hunk.index} data-ui="git-diff-hunk">
                    {remainingBefore > 0 ? (
                      <div
                        data-ui="git-diff-gap-divider"
                        className={
                          isFirst
                            ? 'flex flex-wrap items-center justify-between gap-2 border-b border-border bg-muted/40 px-2.5 py-1 text-ui-xs text-muted-foreground'
                            : 'flex flex-wrap items-center justify-between gap-2 border-y border-border bg-muted/40 px-2.5 py-1 text-ui-xs text-muted-foreground'
                        }
                      >
                        {isFirst ? (
                          <>
                            <Button
                              type="button"
                              variant="ghost"
                              size="xs"
                              data-ui="git-diff-expand-above"
                              onClick={() => expand('above', hunk.index, Math.min(20, remainingBefore))}
                              className="h-6 gap-1 px-1.5 text-ui-xs text-muted-foreground hover:text-foreground touch-or-compact:h-11 touch-or-compact:px-2.5"
                            >
                              <ArrowUp size={11} aria-hidden="true" />
                              <span>
                                Show {Math.min(20, remainingBefore)}{' '}
                                {Math.min(20, remainingBefore) === 1 ? 'line' : 'lines'} above
                              </span>
                            </Button>
                            <span className="tabular-nums text-subtle-foreground">
                              {remainingBefore} {remainingBefore === 1 ? 'line' : 'lines'} hidden
                            </span>
                          </>
                        ) : remainingBefore <= 20 ? (
                          <Button
                            type="button"
                            variant="ghost"
                            size="xs"
                            data-ui="git-diff-expand-gap"
                            onClick={() => expand('above', hunk.index, remainingBefore)}
                            className="h-5 gap-1 px-1.5 text-ui-xs text-muted-foreground hover:text-foreground touch-or-compact:h-9 touch-or-compact:px-2.5"
                          >
                            <ArrowUp size={11} aria-hidden="true" />
                            <span>
                              Show {remainingBefore} hidden {remainingBefore === 1 ? 'line' : 'lines'}
                            </span>
                          </Button>
                        ) : (
                          <>
                            <div className="flex items-center gap-1">
                              {prevHunkIndex !== null ? (
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="xs"
                                  data-ui="git-diff-expand-below"
                                  onClick={() => expand('below', prevHunkIndex, 20)}
                                  className="h-6 gap-1 px-1.5 text-ui-xs text-muted-foreground hover:text-foreground touch-or-compact:h-11 touch-or-compact:px-2.5"
                                >
                                  <ArrowDown size={11} aria-hidden="true" />
                                  <span>Show 20 below</span>
                                </Button>
                              ) : null}
                              <Button
                                type="button"
                                variant="ghost"
                                size="xs"
                                data-ui="git-diff-expand-above"
                                onClick={() => expand('above', hunk.index, 20)}
                                className="h-6 gap-1 px-1.5 text-ui-xs text-muted-foreground hover:text-foreground touch-or-compact:h-11 touch-or-compact:px-2.5"
                              >
                                <ArrowUp size={11} aria-hidden="true" />
                                <span>Show 20 above</span>
                              </Button>
                            </div>
                            <span className="tabular-nums text-subtle-foreground">
                              {remainingBefore} hidden lines
                            </span>
                          </>
                        )}
                      </div>
                    ) : null}

                    <div className="flex items-center justify-between gap-2 border-y border-border-subtle bg-muted/25 px-2.5 py-1 text-ui-xs text-muted-foreground">
                      <span className="min-w-0 truncate type-identifier" title={hunk.context || hunk.header}>
                        {hunk.context ? (
                          <>
                            <span className="text-foreground/80">{hunk.context}</span>
                            <span className="ml-2 text-subtle-foreground">
                              Lines {hunk.additionStart}–
                              {hunk.additionStart + Math.max(1, hunk.additionCount) - 1}
                            </span>
                          </>
                        ) : (
                          `Lines ${hunk.additionStart}–${hunk.additionStart + Math.max(1, hunk.additionCount) - 1}`
                        )}
                      </span>
                      <Button
                        type="button"
                        variant="ghost"
                        size="xs"
                        onClick={() => mentionHunk(hunk)}
                        className="h-5 shrink-0 gap-1 px-1.5 text-ui-xs text-muted-foreground hover:text-foreground touch-or-compact:h-8"
                        title="Mention this hunk in prompt"
                      >
                        <At size={11} aria-hidden="true" />
                        <span>Hunk</span>
                      </Button>
                    </div>

                    {effectiveView === 'unified' ? (
                      <div data-no-swipe="true" className="overflow-x-auto overscroll-x-contain">
                        <UnifiedDiffTable
                          rows={allRows}
                          selectedRows={selectedRows}
                          wordHighlightByKey={wordHighlightByKey}
                          language={language}
                          wrap={wrap}
                          onRowPress={onRowPress}
                          onRowEnter={onRowEnter}
                          onRowClick={onRowClick}
                        />
                      </div>
                    ) : (
                      <SplitDiffTable
                        pairs={splitPairs}
                        selectedRows={selectedRows}
                        language={language}
                        wrap={wrap}
                        onRowPress={onRowPress}
                        onRowEnter={onRowEnter}
                        onRowClick={onRowClick}
                      />
                    )}

                    {isLast && canExpandTrailingLines && (remainingAfter === null || remainingAfter > 0) ? (
                      <div className="flex items-center justify-between gap-2 border-t border-border bg-muted/40 px-2.5 py-1 text-ui-xs text-muted-foreground">
                        <Button
                          type="button"
                          variant="ghost"
                          size="xs"
                          data-ui="git-diff-expand-below"
                          onClick={() =>
                            expand(
                              'below',
                              hunk.index,
                              remainingAfter !== null ? Math.min(20, remainingAfter) : 20,
                            )
                          }
                          className="h-5 gap-1 px-1.5 text-ui-xs text-muted-foreground hover:text-foreground touch-or-compact:h-9 touch-or-compact:px-2.5"
                        >
                          <ArrowDown size={11} aria-hidden="true" />
                          <span>
                            Show {remainingAfter !== null ? Math.min(20, remainingAfter) : 20}{' '}
                            {remainingAfter === 1 ? 'line' : 'lines'} below
                          </span>
                        </Button>
                        {remainingAfter !== null ? (
                          <span className="tabular-nums text-subtle-foreground">
                            {remainingAfter} {remainingAfter === 1 ? 'line' : 'lines'} hidden
                          </span>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                ),
              )}
            </section>
          </div>
        )}
      </div>

      {compact ? (
        <SelectionMentionBar
          reference={mentionReference}
          selectedText={selectedText}
          rangeExtending={rangeExtending}
          onToggleRangeExtend={() => setRangeExtending((prev) => !prev)}
          onClear={clearSelection}
          containerDataUi="git-panel-mention"
          mentionButtonDataUi="git-panel-mention-button"
        />
      ) : (
        <SelectionMentionPill
          reference={mentionReference}
          anchor={anchor}
          portalTarget={scrollRef.current}
          onClear={clearSelection}
          containerDataUi="git-panel-mention"
          buttonDataUi="git-panel-mention-button"
          clearAriaLabel="Clear diff selection"
          labelMaxWidthClass="max-w-52"
        />
      )}

      {compact ? (
        <div
          data-ui="git-mobile-bottom-bar"
          className="flex shrink-0 items-center justify-between gap-1.5 border-t border-border bg-card px-2.5 pt-1.5 pb-[max(0.5rem,env(safe-area-inset-bottom))]"
        >
          <div className="flex items-center gap-1">
            <IconButton
              type="button"
              variant="ghost"
              size="icon-sm"
              disabled={!hasPrev}
              label="Previous changed file"
              onClick={onPrev}
              className="size-10"
            >
              <CaretLeft size={16} aria-hidden="true" />
            </IconButton>
            {files.length > 0 && selectedIndex >= 0 ? (
              <Button
                type="button"
                variant="outline"
                size="xs"
                onClick={() => setPickerOpen(true)}
                className="h-10 gap-1 px-2.5 text-ui-xs tabular-nums"
              >
                <span>
                  {selectedIndex + 1} / {files.length}
                </span>
                <CaretUp size={11} aria-hidden="true" />
              </Button>
            ) : null}
            <IconButton
              type="button"
              variant="ghost"
              size="icon-sm"
              disabled={!hasNext}
              label="Next changed file"
              onClick={onNext}
              className="size-10"
            >
              <CaretRight size={16} aria-hidden="true" />
            </IconButton>
          </div>
          <div className="flex items-center gap-1">
            <Button
              type="button"
              variant={wrap ? 'secondary' : 'ghost'}
              size="xs"
              aria-label={wrap ? 'Disable line wrap' : 'Wrap long lines'}
              onClick={() => setWrap((prev) => !prev)}
              className="h-10 gap-1 px-2.5"
              aria-pressed={wrap}
            >
              <TextAlignLeft size={14} aria-hidden="true" />
              <span className="hidden @[24rem]/inspector:inline">Wrap</span>
            </Button>
            <Button
              type="button"
              variant="outline"
              size="xs"
              aria-label={`Mention ${gitFileName(file.path)}`}
              onClick={mentionWholeFile}
              className="h-10 gap-1 px-2.5"
            >
              <At size={14} aria-hidden="true" />
              <span className="hidden @[24rem]/inspector:inline">Mention</span>
            </Button>
          </div>
        </div>
      ) : hasNext ? (
        <div className="flex shrink-0 items-center justify-end border-t border-border bg-card/60 px-3 py-1.5">
          <Button type="button" variant="outline" size="xs" onClick={onNext} className="gap-1">
            <span>Next changed file</span>
            <CaretRight size={12} aria-hidden="true" />
          </Button>
        </div>
      ) : null}

      <Sheet open={pickerOpen} onOpenChange={setPickerOpen} side="bottom">
        <SheetHeader>
          <SheetTitle>Changed files ({files.length})</SheetTitle>
        </SheetHeader>
        <SheetBody className="max-h-[60dvh] space-y-1 overflow-y-auto px-3 pb-6">
          {files.map((item) => {
            const itemBadge = gitPanelFileBadge(item);
            const activeItem = item.path === file.path;
            return (
              <Button
                key={item.path}
                type="button"
                variant={activeItem ? 'secondary' : 'ghost'}
                onClick={() => {
                  onSelectFile?.(item.path);
                  setPickerOpen(false);
                }}
                className="h-auto min-h-11 w-full justify-between gap-2 px-2.5 py-2 text-left font-normal"
              >
                <span className="flex min-w-0 items-center gap-2">
                  <Badge
                    variant={gitToneBadgeVariant(itemBadge.tone)}
                    size="sm"
                    className="size-5 shrink-0 justify-center px-0"
                    mono
                  >
                    {itemBadge.mark}
                  </Badge>
                  <span className="truncate text-ui-xs font-medium">{item.path}</span>
                </span>
              </Button>
            );
          })}
        </SheetBody>
      </Sheet>
    </div>
  );
}
