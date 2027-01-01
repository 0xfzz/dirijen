import type { GitPanelCommit, GitPanelFileRow, GitPanelMode } from '@dirijen/web-sdk';
import {
  Alert,
  AlertDescription,
  Badge,
  Button,
  defineSurface,
  EmptyState,
  IconButton,
  LoadingState,
  PanelHeaderBar,
  ScrollArea,
  SearchInput,
  Spinner,
} from '@dirijen/web-sdk/ui';
import { cn } from '@dirijen/web-sdk/ui/utils';
import {
  ArrowCounterClockwise,
  ArrowLeft,
  At,
  CaretDown,
  CaretRight,
  FolderSimple,
  GitCommit,
  WarningCircle,
} from '@phosphor-icons/react';
import { useEffect, useMemo, useState } from 'react';
import { handleRovingItemFocus, handleRovingListKeyDown } from '@/lib/roving-focus.ts';
import { DiffStats } from '@/transcript/code-highlight.tsx';
import {
  type GitPanelFileGroup,
  type GitPanelSummary,
  gitCommitMeta,
  gitFileName,
  gitPanelFileBadge,
  gitToneBadgeVariant,
} from './git-panel-view.ts';
import type { HistoryState, SnapshotState } from './use-git-panel-data.ts';

interface GitCommitChooserProps {
  history: HistoryState;
  activeCommit: GitPanelCommit | undefined;
  onBack: () => void;
  onSelectCommit: (sha: string) => void;
}

export const GitCommitChooser = defineSurface('git.commitChooser', GitCommitChooserView);

function GitCommitChooserView({ history, activeCommit, onBack, onSelectCommit }: GitCommitChooserProps) {
  return (
    <div className="flex min-h-0 flex-1 flex-col bg-sidebar/40" data-ui="git-commits-list">
      <PanelHeaderBar>
        <IconButton
          type="button"
          variant="ghost"
          size="icon-sm"
          label="Back to changed files"
          className="touch-or-compact:size-10"
          onClick={onBack}
        >
          <ArrowLeft size={14} aria-hidden="true" />
        </IconButton>
        <span className="text-ui-sm font-semibold text-foreground">Select commit</span>
      </PanelHeaderBar>
      <ScrollArea className="min-h-0 flex-1 p-2">
        {history.loading ? (
          <LoadingState label="Loading commit history…" size="list-roomy" />
        ) : history.commits.length === 0 ? (
          <EmptyState variant="list" title="No commits yet" hint="Unborn branch — no commits recorded yet." />
        ) : (
          <div className="space-y-1">
            {history.commits.map((item) => {
              const isCurrent = item.sha === activeCommit?.sha;
              return (
                <Button
                  key={item.sha}
                  type="button"
                  variant={isCurrent ? 'secondary' : 'ghost'}
                  size="sm"
                  onClick={() => onSelectCommit(item.sha)}
                  className="h-auto w-full flex-col items-start gap-1 rounded-lg border border-transparent px-2.5 py-2 text-left font-normal hover:border-border"
                >
                  <div className="flex w-full items-center gap-1.5">
                    <Badge variant="outline" size="xs" mono className="shrink-0 tabular-nums">
                      {item.shortSha}
                    </Badge>
                    <span className="min-w-0 flex-1 truncate text-ui-xs font-medium text-foreground">
                      {item.subject}
                    </span>
                  </div>
                  <span className="text-ui-xs text-muted-foreground">{gitCommitMeta(item)}</span>
                </Button>
              );
            })}
          </div>
        )}
      </ScrollArea>
    </div>
  );
}

interface GitFileListProps {
  mode: GitPanelMode;
  activeCommit: GitPanelCommit | undefined;
  snapshot: SnapshotState;
  summary: GitPanelSummary;
  fileFilter: string;
  onFileFilterChange: (value: string) => void;
  filteredFiles: readonly GitPanelFileRow[];
  groupedFiles: readonly GitPanelFileGroup[];
  selectedPath: string | null;
  onOpenCommitChooser: () => void;
  onSelectFile: (path: string) => void;
  onMentionFile: (file: GitPanelFileRow) => void;
  onRefresh: () => void;
}

export const GitFileList = defineSurface('git.fileList', GitFileListView);

function GitFileListView({
  mode,
  activeCommit,
  snapshot,
  summary,
  fileFilter,
  onFileFilterChange,
  filteredFiles,
  groupedFiles,
  selectedPath,
  onOpenCommitChooser,
  onSelectFile,
  onMentionFile,
  onRefresh,
}: GitFileListProps) {
  const [statusFilter, setStatusFilter] = useState<'all' | 'M' | 'A' | 'D'>('all');
  const [collapsedDirs, setCollapsedDirs] = useState<ReadonlySet<string>>(() => new Set());

  const statusCounts = useMemo(() => {
    let m = 0;
    let a = 0;
    let d = 0;
    for (const f of snapshot.files) {
      if (f.status === 'M' || f.status === 'R' || f.status === 'U') m += 1;
      else if (f.status === 'A' || f.untracked) a += 1;
      else if (f.status === 'D') d += 1;
    }
    return { all: snapshot.files.length, M: m, A: a, D: d };
  }, [snapshot.files]);

  const visibleGroups = useMemo(() => {
    if (statusFilter === 'all') return groupedFiles;
    const matchesStatus = (f: GitPanelFileRow): boolean => {
      if (statusFilter === 'M') return f.status === 'M' || f.status === 'R' || f.status === 'U';
      if (statusFilter === 'A') return f.status === 'A' || f.untracked;
      return f.status === 'D';
    };
    return groupedFiles
      .map((g) => ({ ...g, files: g.files.filter(matchesStatus) }))
      .filter((g) => g.files.length > 0);
  }, [groupedFiles, statusFilter]);

  useEffect(() => {
    if (statusFilter !== 'all' && statusCounts[statusFilter] === 0) setStatusFilter('all');
  }, [statusCounts, statusFilter]);

  const visibleFilePaths = useMemo(() => {
    const paths = new Set<string>();
    for (const group of visibleGroups) {
      if (group.directory !== '' && collapsedDirs.has(group.directory)) continue;
      for (const file of group.files) paths.add(file.path);
    }
    return paths;
  }, [collapsedDirs, visibleGroups]);
  const hasActiveVisible = selectedPath !== null && visibleFilePaths.has(selectedPath);
  const firstGroup = visibleGroups[0];
  const firstDir = firstGroup !== undefined && firstGroup.directory !== '' ? firstGroup.directory : undefined;
  const firstRootFile =
    firstGroup !== undefined && firstGroup.directory === '' ? firstGroup.files[0]?.path : undefined;

  const toggleDir = (dir: string): void => {
    setCollapsedDirs((prev) => {
      const next = new Set(prev);
      if (next.has(dir)) next.delete(dir);
      else next.add(dir);
      return next;
    });
  };
  return (
    <div className="flex h-full min-h-0 flex-col bg-sidebar/40" data-ui="git-files-rail">
      {mode === 'commit' ? (
        <PanelHeaderBar className="block">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={onOpenCommitChooser}
            className="h-auto w-full justify-between gap-2 px-2.5 py-1.5 text-left font-normal"
          >
            <span className="flex min-w-0 flex-1 items-start gap-2">
              <GitCommit size={15} className="mt-0.5 shrink-0 text-muted-foreground" aria-hidden="true" />
              <span className="min-w-0 flex-1">
                <span className="flex items-center gap-1.5">
                  {activeCommit ? (
                    <Badge variant="secondary" size="sm" className="shrink-0" mono>
                      {activeCommit.shortSha}
                    </Badge>
                  ) : null}
                  <span className="truncate text-ui-xs font-medium text-foreground">
                    {activeCommit ? activeCommit.subject : 'Choose commit…'}
                  </span>
                </span>
                {activeCommit ? (
                  <span className="block truncate text-ui-xs text-muted-foreground">
                    {gitCommitMeta(activeCommit)}
                  </span>
                ) : null}
              </span>
            </span>
            <CaretRight size={13} className="shrink-0 text-muted-foreground" aria-hidden="true" />
          </Button>
        </PanelHeaderBar>
      ) : null}

      {/* One header row: the count on the left, the status filter on the right (was two stacked rows). */}
      <PanelHeaderBar justify="between" wrap gap="stacked">
        <div className="flex min-w-0 items-center gap-2 text-ui-xs">
          <span className="font-medium text-foreground">
            {snapshot.loading && snapshot.files.length === 0 ? 'Scanning changes…' : 'Changed files'}
          </span>
          <span className="tabular-nums text-muted-foreground">{summary.files}</span>
        </div>
        {snapshot.files.length > 0 ? (
          <div className="flex flex-wrap items-center gap-1">
            {(
              [
                { id: 'all', label: 'All', title: 'All changed files' },
                { id: 'M', label: 'M', title: 'Modified' },
                { id: 'A', label: 'A', title: 'Added' },
                { id: 'D', label: 'D', title: 'Deleted' },
              ] as const
            ).map((chip) => {
              if (chip.id !== 'all' && statusCounts[chip.id] === 0) return null;
              const active = statusFilter === chip.id;
              return (
                <Button
                  key={chip.id}
                  type="button"
                  variant={active ? 'secondary' : 'ghost'}
                  size="xs"
                  responsiveTouch
                  title={chip.title}
                  aria-pressed={active}
                  onClick={() => setStatusFilter(chip.id)}
                  className="touch-or-compact:min-w-11"
                >
                  {chip.label} {statusCounts[chip.id]}
                </Button>
              );
            })}
          </div>
        ) : null}
      </PanelHeaderBar>

      {snapshot.files.length > 6 ? (
        <PanelHeaderBar className="block">
          <SearchInput
            value={fileFilter}
            onValueChange={onFileFilterChange}
            placeholder="Filter changed files…"
            aria-label="Filter changed files"
            clearLabel="Clear changed file filter"
            size="xs"
          />
        </PanelHeaderBar>
      ) : null}

      <ScrollArea className="min-h-0 flex-1 px-2 py-2 touch-or-compact:pb-4">
        {snapshot.loading && snapshot.files.length === 0 ? (
          <div role="status" className="px-1">
            <EmptyState variant="sheet" icon={<Spinner />} title="Reading git changes…" />
          </div>
        ) : snapshot.message !== null && snapshot.files.length === 0 ? (
          <div className="px-1">
            <Alert variant="destructive" className="border-0 bg-transparent p-0">
              <EmptyState
                variant="sheet"
                icon={<WarningCircle aria-hidden="true" />}
                title="Could not read changes"
                hint={snapshot.message}
                action={
                  <Button type="button" variant="outline" size="xs" onClick={onRefresh} className="gap-1">
                    <ArrowCounterClockwise size={12} aria-hidden="true" />
                    <span>Retry</span>
                  </Button>
                }
              />
            </Alert>
          </div>
        ) : filteredFiles.length === 0 ? (
          fileFilter.trim() !== '' ? (
            <EmptyState
              variant="list"
              title={`No matches for "${fileFilter.trim()}"`}
              action={
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => onFileFilterChange('')}
                  className="min-h-8 px-2 text-muted-foreground touch-or-compact:min-h-10"
                >
                  Clear filter
                </Button>
              }
            />
          ) : (
            <EmptyState variant="list" title="No changes in this commit" />
          )
        ) : visibleGroups.length === 0 ? (
          <EmptyState
            variant="list"
            title="No files match this status filter"
            action={
              <Button type="button" variant="outline" size="sm" onClick={() => setStatusFilter('all')}>
                Reset status filter
              </Button>
            }
          />
        ) : (
          // biome-ignore lint/a11y/noStaticElementInteractions: roving tabindex container handles arrow-key navigation across child buttons
          <div data-roving-list onKeyDown={handleRovingListKeyDown} className="space-y-3">
            {visibleGroups.map((group) => {
              const isCollapsed = group.directory !== '' && collapsedDirs.has(group.directory);
              return (
                <div key={group.directory || '__root__'} className="space-y-0.5">
                  {group.directory !== '' ? (
                    <Button
                      type="button"
                      variant="ghost"
                      size="xs"
                      data-roving-item
                      tabIndex={!hasActiveVisible && group.directory === firstDir ? 0 : -1}
                      onFocus={handleRovingItemFocus}
                      onClick={() => toggleDir(group.directory)}
                      aria-expanded={!isCollapsed}
                      className="h-auto min-h-0 w-full justify-start gap-1 rounded px-1.5 py-1 text-left type-identifier text-muted-foreground hover:bg-accent/40 hover:text-foreground touch-or-compact:min-h-11"
                    >
                      {isCollapsed ? (
                        <CaretRight size={11} className="shrink-0" aria-hidden="true" />
                      ) : (
                        <CaretDown size={11} className="shrink-0" aria-hidden="true" />
                      )}
                      <FolderSimple size={11} className="shrink-0" aria-hidden="true" />
                      <span className="min-w-0 flex-1 truncate">{group.directory}</span>
                      <span className="shrink-0 tabular-nums text-subtle-foreground">
                        {group.files.length}
                      </span>
                    </Button>
                  ) : null}
                  {isCollapsed
                    ? null
                    : group.files.map((file) => {
                        const badge = gitPanelFileBadge(file);
                        const activeRow = selectedPath === file.path;
                        return (
                          <div
                            key={file.path}
                            className={cn(
                              'group/row flex items-center gap-1 rounded-lg pr-1 transition-colors',
                              activeRow ? 'bg-accent text-accent-foreground' : 'hover:bg-accent/55',
                            )}
                          >
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              data-roving-item
                              tabIndex={
                                activeRow || (!hasActiveVisible && file.path === firstRootFile) ? 0 : -1
                              }
                              onFocus={handleRovingItemFocus}
                              onClick={() => onSelectFile(file.path)}
                              title={file.path}
                              className="h-auto min-h-8 min-w-0 flex-1 justify-between gap-2 rounded-lg px-2 py-1.5 text-left font-normal hover:bg-transparent touch-or-compact:min-h-11"
                            >
                              <span className="flex min-w-0 items-center gap-2">
                                <Badge
                                  variant={gitToneBadgeVariant(badge.tone)}
                                  size="xs"
                                  mono
                                  className="size-5 shrink-0 justify-center px-0"
                                  title={badge.label}
                                >
                                  {badge.mark}
                                </Badge>
                                <span className="truncate text-ui-xs font-medium text-foreground">
                                  {gitFileName(file.path)}
                                </span>
                              </span>
                              <span className="shrink-0">
                                {file.binary ? (
                                  <span className="type-identifier text-muted-foreground">bin</span>
                                ) : (
                                  <DiffStats added={file.additions} removed={file.deletions} />
                                )}
                              </span>
                            </Button>
                            <IconButton
                              type="button"
                              variant="ghost"
                              size="icon-sm"
                              label={`Mention ${gitFileName(file.path)}`}
                              onClick={() => onMentionFile(file)}
                              className="size-6 shrink-0 text-muted-foreground opacity-45 transition-opacity touch-or-compact:size-11 group-hover/row:opacity-100 focus-visible:opacity-100 hover:text-foreground"
                            >
                              <At size={12} aria-hidden="true" />
                            </IconButton>
                          </div>
                        );
                      })}
                </div>
              );
            })}
            {summary.binary + summary.hidden > 0 ? (
              <p className="px-1.5 text-ui-xs text-muted-foreground">
                Skipped files ({summary.binary} binary, {summary.hidden} hidden)
              </p>
            ) : null}
            <p className="px-1.5 text-ui-xs text-muted-foreground">
              Total: {summary.files} {summary.files === 1 ? 'file' : 'files'} · +{summary.additions} −
              {summary.deletions}
            </p>
            {snapshot.message !== null ? (
              <Alert variant="warning">
                <AlertDescription className="text-ui-xs">{snapshot.message}</AlertDescription>
              </Alert>
            ) : null}
          </div>
        )}
      </ScrollArea>
    </div>
  );
}
