import {
  ArrowCounterClockwise,
  ArrowLeft,
  At,
  CaretRight,
  FolderSimple,
  GitCommit,
  GitDiff,
  SpinnerGap,
} from '@phosphor-icons/react';
import { EmptyState } from '@/components/empty-state.tsx';
import { SearchInput } from '@/components/search-input.tsx';
import { Alert, AlertDescription } from '@/components/ui/alert.tsx';
import { Badge } from '@/components/ui/badge.tsx';
import { Button } from '@/components/ui/button.tsx';
import { cn } from '@/lib/utils.ts';
import { DiffStats } from '@/transcript/code-highlight.tsx';
import type { GitPanelCommit, GitPanelFileRow, GitPanelMode } from '../../shared/git-types.ts';
import {
  type GitPanelFileGroup,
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

export function GitCommitChooser({ history, activeCommit, onBack, onSelectCommit }: GitCommitChooserProps) {
  return (
    <div className="flex min-h-0 flex-1 flex-col bg-sidebar/40" data-ui="git-commits-list">
      <div className="flex shrink-0 items-center gap-2 border-b border-border px-3 py-2">
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label="Back to changed files"
          onClick={onBack}
        >
          <ArrowLeft size={14} aria-hidden="true" />
        </Button>
        <span className="text-ui-sm font-semibold text-foreground">Select commit</span>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-2">
        {history.loading ? (
          <div className="flex items-center justify-center gap-2 py-8 text-ui-xs text-muted-foreground">
            <SpinnerGap size={14} className="animate-spin" aria-hidden="true" />
            <span>Loading commit history…</span>
          </div>
        ) : history.commits.length === 0 ? (
          <EmptyState
            size="compact"
            surface="card"
            title="No commits yet"
            hint="This repository has no commit history yet."
          />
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
                    <Badge variant="outline" size="sm" className="shrink-0 font-mono">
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
      </div>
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
  selectedPath,
  onOpenCommitChooser,
  onSelectFile,
  onMentionFile,
  onRefresh,
  onSwitchToCommits,
}: GitFileListProps) {
  return (
    <div className="flex h-full min-h-0 flex-col bg-sidebar/40" data-ui="git-files-rail">
      {mode === 'commit' ? (
        <div className="shrink-0 border-b border-border bg-card/50 px-2.5 py-2">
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

      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border px-3 py-2">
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
        <div className="shrink-0 border-b border-border px-2.5 py-1.5">
          <SearchInput
            value={fileFilter}
            onValueChange={onFileFilterChange}
            placeholder="Filter changed files…"
            aria-label="Filter changed files"
            clearLabel="Clear changed file filter"
            className="h-7.5 compact:text-ui-xs touch-or-compact:h-8"
          />
        </div>
      ) : null}

      <div className="min-h-0 flex-1 overflow-y-auto px-2 py-2">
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
          <EmptyState
            size="compact"
            surface="card"
            icon={<GitDiff size={18} aria-hidden="true" />}
            title={
              fileFilter.trim() !== ''
                ? 'No matching changed files'
                : mode === 'uncommitted'
                  ? 'Working tree is clean'
                  : 'No changes in this commit'
            }
            hint={
              fileFilter.trim() !== ''
                ? `No files matched "${fileFilter.trim()}".`
                : mode === 'uncommitted' && commitCount > 0
                  ? 'Switch to Commits to review recent history.'
                  : undefined
            }
            action={
              fileFilter.trim() === '' && mode === 'uncommitted' && commitCount > 0 ? (
                <Button type="button" variant="outline" size="xs" onClick={onSwitchToCommits}>
                  View recent commits
                </Button>
              ) : undefined
            }
          />
        ) : (
          <div className="space-y-3">
            {snapshot.message !== null ? (
              <Alert variant="warning">
                <AlertDescription className="text-ui-2xs">{snapshot.message}</AlertDescription>
              </Alert>
            ) : null}
            {groupedFiles.map((group) => (
              <div key={group.directory || '__root__'} className="space-y-0.5">
                {group.directory !== '' ? (
                  <div className="flex items-center gap-1 px-1.5 py-0.5 font-mono text-ui-2xs text-muted-foreground">
                    <FolderSimple size={11} className="shrink-0" aria-hidden="true" />
                    <span className="truncate">{group.directory}</span>
                  </div>
                ) : null}
                {group.files.map((file) => {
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
                        onClick={() => onSelectFile(file.path)}
                        title={file.path}
                        className="h-auto min-h-8 min-w-0 flex-1 justify-between gap-2 rounded-lg px-2 py-1.5 text-left font-normal hover:bg-transparent"
                      >
                        <span className="flex min-w-0 items-center gap-2">
                          <Badge
                            variant={gitToneBadgeVariant(badge.tone)}
                            size="sm"
                            className="size-5 shrink-0 justify-center px-0 font-mono"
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
                        className="size-6 shrink-0 text-muted-foreground opacity-0 transition-opacity touch-or-compact:size-7 touch-or-compact:opacity-100 group-hover/row:opacity-100 focus-visible:opacity-100 hover:text-foreground"
                      >
                        <At size={12} aria-hidden="true" />
                      </Button>
                    </div>
                  );
                })}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
