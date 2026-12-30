import type { GitPanelFileRow, Session } from '@dirijen/web-sdk';
import { buildPromptReference, referencePath } from '@dirijen/web-sdk';
import { useCompactViewport } from '@dirijen/web-sdk/client/hooks/use-compact-viewport';
import { useContainerSplit } from '@dirijen/web-sdk/client/hooks/use-container-split';
import { Button, EmptyState, Overridable, SegmentedControl, Slot, useToast } from '@dirijen/web-sdk/ui';
import { ArrowCounterClockwise, GitDiff } from '@phosphor-icons/react';
import { useEffect, useState } from 'react';
import { mentionInComposer } from '@/lib/composer-mention.ts';
import { ResizableSplitPane } from '../components/resizable-split-pane.tsx';
import { DisplayTarget } from '../display/adapter.tsx';
import { openGitDiffSignal } from '../lib/shell-signals.ts';
import { GIT_SPLIT_STORAGE_KEY } from '../lib/storage-keys.ts';
import { INSPECTOR_SPLIT_MIN_WIDTH } from '../lib/viewport.ts';
import { InspectorNoSessionState } from '../panels/inspector-empty-state.tsx';
import { GitDiffView } from './git-diff-view.tsx';
import { GitCommitChooser, GitFileList } from './git-file-list.tsx';
import { gitFileName } from './git-panel-view.ts';
import { ReviewBar } from './review/review-bar.tsx';
import { useGitPanelData } from './use-git-panel-data.ts';

interface GitPanelProps {
  session: Session | undefined;
  active: boolean;
}

export function GitPanel({ session, active }: GitPanelProps) {
  const toast = useToast();
  const compact = useCompactViewport();
  const { ref: containerRef, wide: splitWide } = useContainerSplit(INSPECTOR_SPLIT_MIN_WIDTH);
  const canSplit = !compact && splitWide;
  const [railCollapsed, setRailCollapsed] = useState(false);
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

  // Honor cross-panel navigation from Files -> Changes.
  useEffect(() => {
    const sid = session?.id;
    if (sid === undefined) return;
    const pending = openGitDiffSignal.consumePending(sid);
    if (pending !== null) {
      setMode('uncommitted');
      setSelectingCommit(false);
      setSelectedPath(pending.path);
    }
    return openGitDiffSignal.subscribe((target) => {
      if (target.sessionId !== sid) return;
      openGitDiffSignal.consumePending(sid);
      setMode('uncommitted');
      setSelectingCommit(false);
      setSelectedPath(target.path);
    });
  }, [session?.id, setMode, setSelectedPath, setSelectingCommit]);

  // Auto-select first file in split-wide desktop layout when files load.
  useEffect(() => {
    if (!canSplit) return;
    if (selectedFile === null && filteredFiles.length > 0) {
      const first = filteredFiles[0];
      if (first !== undefined) setSelectedPath(first.path);
    }
  }, [canSplit, filteredFiles, selectedFile, setSelectedPath]);

  if (session === undefined) {
    return (
      <InspectorNoSessionState
        panelId="git"
        icon={<GitDiff size={28} aria-hidden="true" />}
        hint="Select or start a conversation to inspect changes and commit history."
      />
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
      latestCommit={history.commits[0]}
      selectedPath={selectedFile?.path ?? null}
      onOpenCommitChooser={() => setSelectingCommit(true)}
      onSelectFile={setSelectedPath}
      onMentionFile={mentionFile}
      onRefresh={refreshAll}
      onSwitchToCommits={() => setMode('commit')}
    />
  );

  const workingTreeClean = mode === 'uncommitted' && snapshot.files.length === 0;

  const diffNode =
    selectedFile === null || scope === null ? (
      <Overridable
        id="git.diff.empty"
        props={{ sessionId: session.id, mode, clean: workingTreeClean }}
        fallback={() => (
          <div className="flex h-full items-center justify-center bg-background p-6">
            <EmptyState
              variant="watermark"
              icon={<GitDiff size={28} aria-hidden="true" />}
              title={workingTreeClean ? 'No diff to display' : 'Select a changed file'}
              action={
                railCollapsed && canSplit ? (
                  <Button type="button" variant="outline" size="sm" onClick={() => setRailCollapsed(false)}>
                    Show changed files
                  </Button>
                ) : undefined
              }
              shortcuts={workingTreeClean ? undefined : [{ label: 'Mention file', keys: ['@'] }]}
            >
              {workingTreeClean || filteredFiles.length === 0 ? null : (
                <div className="mx-auto w-full max-w-xs space-y-0.5">
                  {filteredFiles.slice(0, 3).map((file) => (
                    <Button
                      key={file.path}
                      type="button"
                      variant="ghost"
                      size="xs"
                      data-ui="git-diff-quick-pick"
                      data-path={file.path}
                      onClick={() => setSelectedPath(file.path)}
                      className="h-auto min-h-8 w-full justify-start gap-2 rounded-md px-2 text-left type-identifier text-muted-foreground hover:bg-accent/50 hover:text-foreground touch-or-compact:min-h-10"
                      title={file.path}
                    >
                      <span className="min-w-0 flex-1 truncate">{file.path}</span>
                    </Button>
                  ))}
                </div>
              )}
            </EmptyState>
          </div>
        )}
      />
    ) : (
      <DisplayTarget
        input={{
          id: `git:${selectedFile.path}`,
          domain: 'git.change',
          kind: selectedFile.status,
          surface: 'inspector',
          payload: {
            file: selectedFile,
            patch: patchByPath.get(selectedFile.path),
            commitSha,
          },
          context: { session, compact: !canSplit },
        }}
        compact={!canSplit}
        fallback={
          <GitDiffView
            key={`${mode}:${commitSha ?? 'working'}:${selectedFile.path}`}
            file={selectedFile}
            patch={patchByPath.get(selectedFile.path)}
            fragment={fragmentByPath.get(selectedFile.path)}
            patchLoading={patchLoading}
            scope={scope}
            cwd={session.cwd}
            commitShortSha={activeCommit?.shortSha ?? null}
            showBack={!canSplit}
            showRailToggle={canSplit}
            railCollapsed={railCollapsed}
            onToggleRail={() => setRailCollapsed((c) => !c)}
            hasPrev={hasPrev}
            hasNext={hasNext}
            files={filteredFiles}
            selectedIndex={selectedIndex}
            onSelectFile={setSelectedPath}
            onBack={() => {
              setSelectedPath(null);
              setRailCollapsed(false);
            }}
            onPrev={() => {
              const prev = filteredFiles[selectedIndex - 1];
              if (prev !== undefined) setSelectedPath(prev.path);
            }}
            onNext={() => {
              const next = filteredFiles[selectedIndex + 1];
              if (next !== undefined) setSelectedPath(next.path);
            }}
          />
        }
      />
    );

  return (
    <div ref={containerRef} className="flex h-full min-h-0 flex-col overflow-hidden" data-ui="git-panel">
      <div className="flex shrink-0 items-center justify-between gap-2 min-h-9 border-b border-border bg-background/95 px-3 py-1.5">
        <SegmentedControl
          size="xs"
          aria-label="Changes scope"
          value={mode}
          onValueChange={(next) => {
            setMode(next);
            setSelectedPath(null);
            setSelectingCommit(false);
            setRailCollapsed(false);
          }}
          options={[
            { value: 'uncommitted', label: 'Uncommitted' },
            { value: 'commit', label: 'Commits' },
          ]}
        />
        <div className="flex items-center gap-1">
          <Slot id="git.panel.actions" context={{ sessionId: session.id }} />
          <Button
            type="button"
            variant="ghost"
            size="xs"
            onClick={refreshAll}
            loading={snapshot.loading}
            aria-label="Refresh git status"
            title="Refresh git status and history"
            className="gap-1 text-muted-foreground hover:text-foreground"
          >
            <ArrowCounterClockwise size={13} aria-hidden="true" />
            <span className="hidden compact:inline">Refresh</span>
          </Button>
        </div>
      </div>

      {canSplit ? (
        <Overridable
          id="git.panel.layout"
          props={{
            session,
            mode,
            selectedFile,
            railCollapsed,
            onToggleRail: () => setRailCollapsed((c) => !c),
          }}
          fallback={() => (
            <ResizableSplitPane
              storageKey={GIT_SPLIT_STORAGE_KEY}
              groupId="git-split"
              primaryCollapsed={railCollapsed}
              primary={fileRailNode}
              secondary={diffNode}
              separatorLabel="Resize changed files list and diff viewer"
            />
          )}
        />
      ) : selectedFile !== null && !selectingCommit ? (
        diffNode
      ) : (
        fileRailNode
      )}

      <ReviewBar sessionId={session.id} />
    </div>
  );
}
