import { ArrowCounterClockwise, GitDiff } from '@phosphor-icons/react';
import { useEffect } from 'react';
import { EmptyState } from '@/components/empty-state.tsx';
import { SegmentedControl } from '@/components/segmented-control.tsx';
import { useToast } from '@/components/toast-provider.tsx';
import { Button } from '@/components/ui/button.tsx';
import { mentionInComposer } from '@/lib/composer-mention.ts';
import type { Session } from '../../shared/api.ts';
import type { GitPanelFileRow } from '../../shared/git-types.ts';
import { buildPromptReference, referencePath } from '../../shared/prompt-reference.ts';
import { useContainerSplit } from '../hooks/use-container-split.ts';
import { GitDiffView } from './git-diff-view.tsx';
import { GitCommitChooser, GitFileList } from './git-file-list.tsx';
import { gitFileName } from './git-panel-view.ts';
import { useGitPanelData } from './use-git-panel-data.ts';

interface GitPanelProps {
  session: Session | undefined;
  active: boolean;
}

export function GitPanel({ session, active }: GitPanelProps) {
  const toast = useToast();
  const { ref: containerRef, wide: splitWide } = useContainerSplit(560);
  const {
    mode,
    setMode,
    commitSha,
    setCommitSha,
    selectingCommit,
    setSelectingCommit,
    setSelectedPath,
    fileFilter,
    setFileFilter,
    history,
    snapshot,
    scope,
    refreshAll,
    patchByPath,
    fragmentByPath,
    patchLoading,
    filteredFiles,
    groupedFiles,
    summary,
    selectedFile,
    activeCommit,
  } = useGitPanelData(session, active);

  // Auto-select first file in split-wide desktop layout when files load.
  useEffect(() => {
    if (!splitWide) return;
    if (selectedFile === null && filteredFiles.length > 0) {
      const first = filteredFiles[0];
      if (first !== undefined) setSelectedPath(first.path);
    }
  }, [filteredFiles, selectedFile, setSelectedPath, splitWide]);

  if (session === undefined) {
    return (
      <div className="flex h-full items-center justify-center p-4">
        <EmptyState
          size="compact"
          surface="card"
          icon={<GitDiff size={18} aria-hidden="true" />}
          title="No chat selected"
          hint="Select or start a conversation to inspect uncommitted changes and commit history."
        />
      </div>
    );
  }

  const selectedIndex =
    selectedFile === null ? -1 : filteredFiles.findIndex((f) => f.path === selectedFile.path);
  const hasPrev = selectedIndex > 0;
  const hasNext = selectedIndex >= 0 && selectedIndex < filteredFiles.length - 1;

  const mentionFile = (file: GitPanelFileRow): void => {
    const commitRef = mode === 'commit' && activeCommit ? `commit ${activeCommit.shortSha}` : undefined;
    const ref = buildPromptReference({
      kind: 'git-diff',
      label: referencePath(session.cwd, file.path),
      name: gitFileName(file.path),
      token: `@${file.path}`,
      context: commitRef,
    });
    if (ref === null) return;
    mentionInComposer(ref);
    toast.push(`Added ${gitFileName(file.path)} to prompt`, 'info');
  };

  const fileRailNode = selectingCommit ? (
    <GitCommitChooser
      history={history}
      activeCommit={activeCommit}
      onBack={() => setSelectingCommit(false)}
      onSelectCommit={(sha) => {
        setCommitSha(sha);
        setSelectedPath(null);
        setSelectingCommit(false);
      }}
    />
  ) : (
    <GitFileList
      mode={mode}
      activeCommit={activeCommit}
      commitCount={history.commits.length}
      snapshot={snapshot}
      summary={summary}
      fileFilter={fileFilter}
      onFileFilterChange={setFileFilter}
      filteredFiles={filteredFiles}
      groupedFiles={groupedFiles}
      selectedPath={selectedFile?.path ?? null}
      onOpenCommitChooser={() => setSelectingCommit(true)}
      onSelectFile={setSelectedPath}
      onMentionFile={mentionFile}
      onRefresh={refreshAll}
      onSwitchToCommits={() => setMode('commit')}
    />
  );

  const diffNode =
    selectedFile === null || scope === null ? (
      <div className="flex h-full items-center justify-center p-6">
        <EmptyState
          size="compact"
          surface="card"
          icon={<GitDiff size={18} aria-hidden="true" />}
          title="Select a changed file"
          hint="Pick a file on the right to inspect its diff and select lines to mention."
        />
      </div>
    ) : (
      <GitDiffView
        key={`${mode}:${commitSha ?? 'working'}:${selectedFile.path}`}
        file={selectedFile}
        patch={patchByPath.get(selectedFile.path)}
        fragment={fragmentByPath.get(selectedFile.path)}
        patchLoading={patchLoading}
        scope={scope}
        cwd={session.cwd}
        commitShortSha={activeCommit?.shortSha ?? null}
        showBack={!splitWide}
        wide={splitWide}
        hasPrev={hasPrev}
        hasNext={hasNext}
        onBack={() => setSelectedPath(null)}
        onPrev={() => {
          const prev = filteredFiles[selectedIndex - 1];
          if (prev !== undefined) setSelectedPath(prev.path);
        }}
        onNext={() => {
          const next = filteredFiles[selectedIndex + 1];
          if (next !== undefined) setSelectedPath(next.path);
        }}
      />
    );

  return (
    <div ref={containerRef} className="flex h-full min-h-0 flex-col overflow-hidden" data-ui="git-panel">
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border bg-background px-3 py-1.5">
        <SegmentedControl
          size="xs"
          aria-label="Changes scope"
          value={mode}
          onValueChange={(next) => {
            setMode(next);
            setSelectedPath(null);
            setSelectingCommit(false);
          }}
          options={[
            { value: 'uncommitted', label: 'Uncommitted' },
            { value: 'commit', label: 'Commits' },
          ]}
        />
        <Button
          type="button"
          variant="ghost"
          size="xs"
          onClick={refreshAll}
          title="Refresh git status and history"
          className="gap-1 text-muted-foreground touch-or-compact:min-h-8 hover:text-foreground"
        >
          <ArrowCounterClockwise
            size={13}
            className={snapshot.loading ? 'animate-spin' : ''}
            aria-hidden="true"
          />
          <span className="hidden compact:inline">Refresh</span>
        </Button>
      </div>

      {splitWide ? (
        <div className="flex min-h-0 flex-1 flex-row overflow-hidden">
          <div className="flex min-w-0 flex-1 flex-col">{diffNode}</div>
          <div className="flex w-[36%] max-w-76 min-w-48 shrink-0 flex-col border-l border-border">
            {fileRailNode}
          </div>
        </div>
      ) : selectedFile !== null && !selectingCommit ? (
        diffNode
      ) : (
        fileRailNode
      )}
    </div>
  );
}
