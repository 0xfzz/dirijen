import { ArrowDown, ArrowUp, CaretRight, SpinnerGap } from '@phosphor-icons/react';
import {
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useToast } from '@/components/toast-provider.tsx';
import { Alert, AlertDescription } from '@/components/ui/alert.tsx';
import { Button } from '@/components/ui/button.tsx';
import { FloatingMentionPill } from '@/files/floating-mention-pill.tsx';
import { mentionInComposer } from '@/lib/composer-mention.ts';
import { clampFloatingAnchor, type FloatingAnchor } from '@/lib/mention-anchor.ts';
import { useEscapeDismiss } from '@/lib/use-selection-mention.ts';
import { languageFromPath } from '../../shared/file-kind.ts';
import type {
  GitPanelFileRow,
  GitPanelPatchFragment,
  GitPanelScope,
  GitPanelViewMode,
} from '../../shared/git-types.ts';
import { buildPromptReference, MENTION_OWN_ATTRIBUTE, referencePath } from '../../shared/prompt-reference.ts';
import { GitDiffHeader, SplitDiffTable, UnifiedDiffTable } from './diff-tables.tsx';
import { gitFileName, gitPanelPatchNote } from './git-panel-view.ts';
import type { ParsedPatchFile } from './patch-parser.ts';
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
  readonly wide: boolean;
  readonly hasNext: boolean;
  readonly hasPrev: boolean;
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
  wide,
  hasNext,
  hasPrev,
  onBack,
  onNext,
  onPrev,
}: GitDiffViewProps) {
  const toast = useToast();
  const scrollRef = useRef<HTMLDivElement>(null);

  const [viewMode, setViewMode] = useState<GitPanelViewMode>('unified');
  const [wrap, setWrap] = useState(true);

  const effectiveView: GitPanelViewMode = wide ? viewMode : 'unified';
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
  const [anchor, setAnchor] = useState<FloatingAnchor | null>(null);
  const anchorElRef = useRef<HTMLElement | null>(null);
  const dragStateRef = useRef<{ anchorIdx: number; moved: boolean } | null>(null);
  const dragEndedRef = useRef(false);

  const measureAnchor = useCallback((): void => {
    const rect = anchorElRef.current?.getBoundingClientRect();
    if (rect === undefined) return;
    setAnchor(
      clampFloatingAnchor(rect, {
        maxWidth: window.innerWidth >= 900 ? 360 : 280,
        height: 52,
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

  useEffect(() => {
    const finish = (): void => {
      dragEndedRef.current = dragStateRef.current?.moved === true;
      dragStateRef.current = null;
    };
    window.addEventListener('pointerup', finish);
    window.addEventListener('pointercancel', finish);
    return () => {
      window.removeEventListener('pointerup', finish);
      window.removeEventListener('pointercancel', finish);
    };
  }, []);

  useEffect(() => {
    const node = scrollRef.current;
    node?.addEventListener('scroll', measureAnchor, { passive: true });
    window.addEventListener('resize', measureAnchor);
    return () => {
      node?.removeEventListener('scroll', measureAnchor);
      window.removeEventListener('resize', measureAnchor);
    };
  }, [measureAnchor]);

  const clearSelection = useCallback((): void => {
    setSelectedRows(new Set());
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
    if (event.shiftKey && selectedRows.size > 0) {
      const clickedIdx = rowIndexMap.get(rowKey);
      const selectedIndices = visibleRows
        .map((r, i) => (selectedRows.has(r.key) ? i : -1))
        .filter((i) => i >= 0);
      if (clickedIdx !== undefined && selectedIndices.length > 0) {
        const firstIdx = selectedIndices[0] as number;
        const start = Math.min(firstIdx, clickedIdx);
        const end = Math.max(firstIdx, clickedIdx);
        setSelectedRows(new Set(visibleRows.slice(start, end + 1).map((r) => r.key)));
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
    placeAnchor(event.currentTarget);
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
      className="flex h-full min-h-0 min-w-0 flex-1 flex-col bg-background"
      data-ui="git-diff-view"
      {...{ [MENTION_OWN_ATTRIBUTE]: '' }}
    >
      <GitDiffHeader
        file={file}
        showBack={showBack}
        wide={wide}
        wrap={wrap}
        viewMode={viewMode}
        hasPrev={hasPrev}
        hasNext={hasNext}
        onBack={onBack}
        onPrev={onPrev}
        onNext={onNext}
        onMentionWholeFile={mentionWholeFile}
        onToggleWrap={() => setWrap((prev) => !prev)}
        onChangeViewMode={setViewMode}
      />

      <div
        ref={scrollRef}
        className="min-h-0 flex-1 overflow-auto bg-code px-3 py-3"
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
            <div className="text-ui-2xs text-subtle-foreground">
              Click or drag across diff lines to mention a range in your prompt.
            </div>

            <section className="overflow-hidden rounded-lg border border-border/80 bg-background shadow-card">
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
                            ? 'flex flex-wrap items-center justify-between gap-2 border-b border-border/60 bg-muted/40 px-2.5 py-1 text-ui-2xs text-muted-foreground'
                            : 'flex flex-wrap items-center justify-between gap-2 border-y border-border/60 bg-muted/40 px-2.5 py-1 text-ui-2xs text-muted-foreground'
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
                              className="h-5 gap-1 px-1.5 text-ui-2xs text-muted-foreground touch-or-compact:min-h-7 hover:text-foreground"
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
                            className="h-5 gap-1 px-1.5 text-ui-2xs text-muted-foreground touch-or-compact:min-h-7 hover:text-foreground"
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
                                  className="h-5 gap-1 px-1.5 text-ui-2xs text-muted-foreground touch-or-compact:min-h-7 hover:text-foreground"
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
                                className="h-5 gap-1 px-1.5 text-ui-2xs text-muted-foreground touch-or-compact:min-h-7 hover:text-foreground"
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

                    {effectiveView === 'unified' ? (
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
                      <div className="flex items-center justify-between gap-2 border-t border-border/60 bg-muted/40 px-2.5 py-1 text-ui-2xs text-muted-foreground">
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
                          className="h-5 gap-1 px-1.5 text-ui-2xs text-muted-foreground touch-or-compact:min-h-7 hover:text-foreground"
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

      <FloatingMentionPill
        reference={mentionReference}
        anchor={anchor}
        onClear={clearSelection}
        containerDataUi="git-panel-mention"
        buttonDataUi="git-panel-mention-button"
        clearAriaLabel="Clear diff selection"
        labelMaxWidthClass="max-w-52"
      />

      {hasNext ? (
        <div className="flex shrink-0 items-center justify-end border-t border-border bg-card/60 px-3 py-1.5">
          <Button type="button" variant="outline" size="xs" onClick={onNext} className="gap-1">
            <span>Next changed file</span>
            <CaretRight size={12} aria-hidden="true" />
          </Button>
        </div>
      ) : null}
    </div>
  );
}
