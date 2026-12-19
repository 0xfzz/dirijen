import type { GitPanelCommit, GitPanelFileRow, GitPanelMode } from '@dirijen/web-sdk';
import {
  Alert,
  AlertDescription,
  Badge,
  Button,
  EmptyState,
  ScrollArea,
  SearchInput,
} from '@dirijen/web-sdk/ui';
import { cn } from '@dirijen/web-sdk/ui/utils';
import {
  ArrowCounterClockwise,
  ArrowLeft,
  ArrowRight,
  At,
  CaretDown,
  CaretRight,
  CheckCircle,
  FolderSimple,
  GitCommit,
  SpinnerGap,
} from '@phosphor-icons/react';
import { useEffect, useMemo, useState } from 'react';
import { handleRovingItemFocus, handleRovingListKeyDown } from '@/lib/roving-focus.ts';
import { DiffStats } from '@/transcript/code-highlight.tsx';
import { type GitPanelFileGroup, gitCommitMeta, gitFileName, gitPanelFileBadge } from './git-panel-view.ts';
import type { HistoryState, SnapshotState } from './use-git-panel-data.ts';

interface GitCommitChooserProps {
  history: HistoryState;
  activeCommit: GitPanelCommit | undefined;
  onBack: () => void;
  onSelectCommit: (sha: string) => void;
}

export function GitCommitChooser({ history, activeCommit, onBack, onSelectCommit }: GitCommitChooserProps) {
  return (
    <div className="flex min-h-0 flex-1 flex-col bg-sidebar/40" data-ui="git-commits-list">
      <div className="flex shrink-0 items-center gap-2 min-h-9 border-b border-border bg-background/95 px-3 py-1.5">
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label="Back to changed files"
          className="touch-or-compact:size-10"
          onClick={onBack}
        >
          <ArrowLeft size={14} aria-hidden="true" />
        </Button>
        <span className="text-ui-sm font-semibold text-foreground">Select commit</span>
      </div>
      <ScrollArea className="min-h-0 flex-1 p-2">
        {history.loading ? (
          <div className="flex items-center justify-center gap-2 py-8 text-ui-xs text-muted-foreground">
            <SpinnerGap size={14} className="animate-spin" aria-hidden="true" />
            <span>Loading commit history…</span>
          </div>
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
                  className="h-auto w-full flex-col items-start gap-1 rounded-lg border border-transparent px-2.5 py-2 text-left font-normal hover:border-border/70"
                >
                  <div className="flex w-full items-center gap-1.5">
                    <Badge variant="outline" size="xs" mono className="shrink-0 tabular-nums">
                      {item.shortSha}
                    </Badge>
                    <span className="min-w-0 flex-1 truncate text-ui-xs font-medium text-foreground">
                      {item.subject}
                    </span>
                  </div>
                  <span className="text-ui-2xs text-muted-foreground">{gitCommitMeta(item)}</span>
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
  commitCount: number;
  snapshot: SnapshotState;
  summary: { files: number; additions: number; deletions: number };
  fileFilter: string;
  onFileFilterChange: (value: string) => void;
  filteredFiles: readonly GitPanelFileRow[];
  groupedFiles: readonly GitPanelFileGroup[];
  latestCommit?: GitPanelCommit | undefined;
  selectedPath: string | null;
  onOpenCommitChooser: () => void;
  onSelectFile: (path: string) => void;
  onMentionFile: (file: GitPanelFileRow) => void;
  onRefresh: () => void;
  onSwitchToCommits: () => void;
}

export function GitFileList({
  mode,
  activeCommit,
  commitCount,
  snapshot,
  summary,
  fileFilter,
  onFileFilterChange,
  filteredFiles,
  groupedFiles,
  latestCommit,
  selectedPath,
  onOpenCommitChooser,
  onSelectFile,
  onMentionFile,
  onRefresh,
  onSwitchToCommits,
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
        <div className="shrink-0 min-h-9 border-b border-border bg-background/95 px-3 py-1.5">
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
                    <Badge variant="secondary" size="sm" className="shrink-0 font-mono">
                      {activeCommit.shortSha}
                    </Badge>
                  ) : null}
                  <span className="truncate text-ui-xs font-medium text-foreground">
                    {activeCommit ? activeCommit.subject : 'Choose commit…'}
                  </span>
                </span>
                {activeCommit ? (
                  <span className="block truncate text-ui-2xs text-muted-foreground">
                    {gitCommitMeta(activeCommit)}
                  </span>
                ) : null}
              </span>
            </span>
            <CaretRight size={13} className="shrink-0 text-muted-foreground" aria-hidden="true" />
          </Button>
        </div>
      ) : null}

      <div className="flex shrink-0 items-center justify-between gap-2 min-h-9 border-b border-border bg-background/95 px-3 py-1.5">
        <div className="flex min-w-0 items-center gap-2 text-ui-xs">
          <span className="font-medium text-foreground">
            {snapshot.loading && snapshot.files.length === 0
              ? 'Scanning changes…'
              : `${summary.files} ${summary.files === 1 ? 'file' : 'files'}`}
          </span>
          {snapshot.files.length > 0 && (summary.additions > 0 || summary.deletions > 0) ? (
            <DiffStats added={summary.additions} removed={summary.deletions} />
          ) : null}
        </div>
      </div>

      {snapshot.files.length > 6 ? (
        <div className="shrink-0 min-h-9 border-b border-border bg-background/95 px-3 py-1.5">
          <SearchInput
            value={fileFilter}
            onValueChange={onFileFilterChange}
            placeholder="Filter changed files…"
            aria-label="Filter changed files"
            clearLabel="Clear changed file filter"
            className="h-7.5 text-ui-xs touch-or-compact:h-8 touch-or-compact:text-ui-xl"
          />
        </div>
      ) : null}

      {snapshot.files.length > 0 ? (
        <div className="flex shrink-0 flex-wrap items-center gap-1 min-h-9 border-b border-border bg-background/95 px-3 py-1.5">
          {(
            [
              { id: 'all', label: `All ${statusCounts.all}` },
              { id: 'M', label: `Modified ${statusCounts.M}` },
              { id: 'A', label: `Added ${statusCounts.A}` },
              { id: 'D', label: `Deleted ${statusCounts.D}` },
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
                onClick={() => setStatusFilter(chip.id)}
                className="h-6 px-2 text-ui-2xs touch-or-compact:h-8"
              >
                {chip.label}
              </Button>
            );
          })}
        </div>
      ) : null}

      <ScrollArea className="min-h-0 flex-1 px-2 py-2">
        {snapshot.loading && snapshot.files.length === 0 ? (
          <div className="flex items-center justify-center gap-2 py-10 text-ui-xs text-muted-foreground">
            <SpinnerGap size={14} className="animate-spin" aria-hidden="true" />
            <span>Reading git changes…</span>
          </div>
        ) : snapshot.message !== null && snapshot.files.length === 0 ? (
          <div className="space-y-3 p-1">
            <Alert variant="destructive">
              <AlertDescription className="text-ui-xs">{snapshot.message}</AlertDescription>
            </Alert>
            <Button type="button" variant="outline" size="xs" onClick={onRefresh} className="gap-1">
              <ArrowCounterClockwise size={12} aria-hidden="true" />
              <span>Retry</span>
            </Button>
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
          ) : mode === 'uncommitted' ? (
            <div data-ui="git-clean-state" className="px-2.5 py-4">
              <div className="flex items-center gap-2">
                <CheckCircle size={15} className="shrink-0 text-positive/80" aria-hidden="true" />
                <span className="text-ui-xs font-medium text-foreground/90">Working tree clean</span>
              </div>
              {latestCommit === undefined ? null : (
                <p
                  className="mt-1.5 truncate font-mono text-ui-2xs text-muted-foreground"
                  title={`${latestCommit.shortSha} · ${latestCommit.subject}`}
                >
                  {latestCommit.shortSha} · {latestCommit.subject}
                </p>
              )}
              {commitCount === 0 ? null : (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={onSwitchToCommits}
                  className="mt-1.5 min-h-8 gap-1 px-0 text-muted-foreground touch-or-compact:min-h-10"
                >
                  <span>Browse recent commits</span>
                  <ArrowRight size={12} aria-hidden="true" />
                </Button>
              )}
            </div>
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
            {snapshot.message !== null ? (
              <Alert variant="warning">
                <AlertDescription className="text-ui-2xs">{snapshot.message}</AlertDescription>
              </Alert>
            ) : null}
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
                      className="h-auto min-h-0 w-full justify-start gap-1 rounded px-1.5 py-1 text-left font-mono text-ui-2xs font-normal text-muted-foreground hover:bg-accent/40 hover:text-foreground touch-or-compact:min-h-9"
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
                                  variant="warning-subtle"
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
                                  <span className="font-mono text-ui-2xs text-muted-foreground">bin</span>
                                ) : (
                                  <DiffStats added={file.additions} removed={file.deletions} />
                                )}
                              </span>
                            </Button>
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon-sm"
                              aria-label={`Mention ${gitFileName(file.path)}`}
                              title={`Mention ${file.path}`}
                              onClick={() => onMentionFile(file)}
                              className="size-6 shrink-0 text-muted-foreground opacity-0 transition-opacity touch-or-compact:size-10 touch-or-compact:opacity-100 group-hover/row:opacity-100 focus-visible:opacity-100 hover:text-foreground"
                            >
                              <At size={12} aria-hidden="true" />
                            </Button>
                          </div>
                        );
                      })}
                </div>
              );
            })}
          </div>
        )}
      </ScrollArea>
    </div>
  );
}
