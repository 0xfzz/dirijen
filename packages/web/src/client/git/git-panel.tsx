import type { GitPanelFileRow, GitPanelMode, Session } from '@dirijen/web-sdk';
import { buildPromptReference, referencePath } from '@dirijen/web-sdk';
import { useCompactViewport } from '@dirijen/web-sdk/client/hooks/use-compact-viewport';
import { useContainerSplit } from '@dirijen/web-sdk/client/hooks/use-container-split';
import { defineSurface, useInspectorPresentation, useToast } from '@dirijen/web-sdk/ui';
import { GitDiff } from '@phosphor-icons/react';
import { type ComponentProps, type ReactNode, useCallback, useEffect, useState } from 'react';
import { mentionInComposer } from '@/lib/composer-mention.ts';
import { ResizableSplitPane } from '../components/resizable-split-pane.tsx';
import { DisplayTarget } from '../display/adapter.tsx';
import { openGitDiffSignal } from '../lib/shell-signals.ts';
import { GIT_SPLIT_STORAGE_KEY } from '../lib/storage-keys.ts';
import { INSPECTOR_SPLIT_MIN_WIDTH } from '../lib/viewport.ts';
import { InspectorNoSessionState } from '../panels/inspector-empty-state.tsx';
import { GitDiffView } from './git-diff-view.tsx';
import { GitCommitChooser, GitFileList } from './git-file-list.tsx';
import {
  GitDiffEmptyState,
  GitListStateCard,
  GitPanelScopeChips,
  GitPanelToolbar,
} from './git-panel-sections.tsx';
import { gitFileName } from './git-panel-view.ts';
import { ReviewBar } from './review/review-bar.tsx';
import { type SnapshotState, useGitPanelData } from './use-git-panel-data.ts';

interface GitPanelProps {
  session: Session | undefined;
  active: boolean;
}

/** Working-tree listing state, or null when there are changed files to list. */
function workingTreeListState(
  mode: GitPanelMode,
  snapshot: SnapshotState,
): 'loading' | 'error' | 'empty' | null {
  if (mode !== 'uncommitted' || snapshot.files.length > 0) return null;
  if (snapshot.loading) return 'loading';
  return snapshot.message !== null ? 'error' : 'empty';
}

/** Files -> Changes navigation: a pending or live signal selects the file in the uncommitted diff. */
function useCrossPanelDiffNavigation(sessionId: string | undefined, openDiff: (path: string) => void): void {
  useEffect(() => {
    if (sessionId === undefined) return;
    const pending = openGitDiffSignal.consumePending(sessionId);
    if (pending !== null) openDiff(pending.path);
    return openGitDiffSignal.subscribe((target) => {
      if (target.sessionId !== sessionId) return;
      openGitDiffSignal.consumePending(sessionId);
      openDiff(target.path);
    });
  }, [sessionId, openDiff]);
}

interface GitLayoutProps {
  readonly session: Session;
  readonly mode: string;
  readonly selectedFile: object | null;
  readonly railCollapsed: boolean;
  readonly onToggleRail: () => void;
  readonly primary: ReactNode;
  readonly secondary: ReactNode;
}

function GitLayout({ railCollapsed, primary, secondary }: GitLayoutProps) {
  return (
    <ResizableSplitPane
      storageKey={GIT_SPLIT_STORAGE_KEY}
      groupId="git-split"
      primaryCollapsed={railCollapsed}
      primary={primary}
      secondary={secondary}
      separatorLabel="Resize changed files list and diff viewer"
    />
  );
}

const GitLayoutSurface = defineSurface('git.panel.layout', GitLayout);
const DiffEmptySurface = defineSurface(
  'git.diff.empty',
  ({
    sessionId: _sessionId,
    mode: _mode,
    clean,
    ...state
  }: Omit<ComponentProps<typeof GitDiffEmptyState>, 'workingTreeClean'> & {
    readonly sessionId: string;
    readonly mode: string;
    readonly clean: boolean;
  }) => <GitDiffEmptyState {...state} workingTreeClean={clean} />,
);

function GitPanelHeaderBar({
  compact,
  canSplit,
  selectedFile,
  selectingCommit,
  sessionId,
  mode,
  loading,
  onScopeChange,
  onRefresh,
}: {
  readonly compact: boolean;
  readonly canSplit: boolean;
  readonly selectedFile: GitPanelFileRow | null;
  readonly selectingCommit: boolean;
  readonly sessionId: string;
  readonly mode: GitPanelMode;
  readonly loading: boolean;
  readonly onScopeChange: (next: GitPanelMode) => void;
  readonly onRefresh: () => void;
}) {
  if (compact) {
    if (!canSplit && selectedFile !== null && !selectingCommit) return null;
    return (
      <GitPanelScopeChips
        sessionId={sessionId}
        mode={mode}
        loading={loading}
        onScopeChange={onScopeChange}
        onRefresh={onRefresh}
      />
    );
  }
  return (
    <GitPanelToolbar
      sessionId={sessionId}
      mode={mode}
      loading={loading}
      onScopeChange={onScopeChange}
      onRefresh={onRefresh}
    />
  );
}

function useAutoSelectFirstFile(
  canSplit: boolean,
  selectedFile: GitPanelFileRow | null,
  filteredFiles: readonly GitPanelFileRow[],
  setSelectedPath: (path: string | null) => void,
): void {
  useEffect(() => {
    if (!canSplit || selectedFile !== null) return;
    const first = filteredFiles[0];
    if (first !== undefined) setSelectedPath(first.path);
  }, [canSplit, filteredFiles, selectedFile, setSelectedPath]);
}

function useGitPanelCompact(): boolean {
  const compactViewport = useCompactViewport();
  const { overlay } = useInspectorPresentation();
  return overlay || compactViewport;
}

function GitPanelBody({
  canSplit,
  selectingCommit,
  selectedFile,
  session,
  mode,
  railCollapsed,
  onToggleRail,
  fileRailNode,
  diffNode,
}: {
  readonly canSplit: boolean;
  readonly selectingCommit: boolean;
  readonly selectedFile: GitPanelFileRow | null;
  readonly session: Session;
  readonly mode: GitPanelMode;
  readonly railCollapsed: boolean;
  readonly onToggleRail: () => void;
  readonly fileRailNode: ReactNode;
  readonly diffNode: ReactNode;
}) {
  if (canSplit) {
    return (
      <GitLayoutSurface
        session={session}
        mode={mode}
        selectedFile={selectedFile}
        railCollapsed={railCollapsed}
        onToggleRail={onToggleRail}
        primary={fileRailNode}
        secondary={diffNode}
      />
    );
  }
  return selectedFile !== null && !selectingCommit ? diffNode : fileRailNode;
}

function mentionGitFile(
  session: Session,
  mode: GitPanelMode,
  activeCommit: { readonly shortSha: string } | undefined,
  file: GitPanelFileRow,
  pushToast: (message: string, variant: 'info') => void,
): void {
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
  pushToast(`Added ${gitFileName(file.path)} to prompt`, 'info');
}

export const GitPanel = defineSurface('git.panel', GitPanelView);

function GitPanelView({ session, active }: GitPanelProps) {
  const toast = useToast();
  const compact = useGitPanelCompact();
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

  const openDiff = useCallback(
    (path: string) => {
      setMode('uncommitted');
      setSelectingCommit(false);
      setSelectedPath(path);
    },
    [setMode, setSelectedPath, setSelectingCommit],
  );
  useCrossPanelDiffNavigation(session?.id, openDiff);

  useAutoSelectFirstFile(canSplit, selectedFile, filteredFiles, setSelectedPath);

  if (session === undefined) {
    return (
      <InspectorNoSessionState
        panelId="git"
        icon={<GitDiff size={28} aria-hidden="true" />}
        hint="Select or start a conversation to inspect changes and commit history."
      />
    );
  }

  const selectScope = (next: GitPanelMode): void => {
    setMode(next);
    setSelectedPath(null);
    setSelectingCommit(false);
    setRailCollapsed(false);
  };

  const selectedIndex =
    selectedFile === null ? -1 : filteredFiles.findIndex((f) => f.path === selectedFile.path);
  const hasPrev = selectedIndex > 0;
  const hasNext = selectedIndex >= 0 && selectedIndex < filteredFiles.length - 1;

  const stepFile = (delta: -1 | 1): void => {
    const target = filteredFiles[selectedIndex + delta];
    if (target !== undefined) setSelectedPath(target.path);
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
      snapshot={snapshot}
      summary={summary}
      fileFilter={fileFilter}
      onFileFilterChange={setFileFilter}
      filteredFiles={filteredFiles}
      groupedFiles={groupedFiles}
      selectedPath={selectedFile?.path ?? null}
      onOpenCommitChooser={() => setSelectingCommit(true)}
      onSelectFile={setSelectedPath}
      onMentionFile={(file) => mentionGitFile(session, mode, activeCommit, file, toast.push)}
      onRefresh={refreshAll}
    />
  );

  const workingTreeClean = mode === 'uncommitted' && snapshot.files.length === 0;

  const diffNode =
    selectedFile === null || scope === null ? (
      <DiffEmptySurface
        sessionId={session.id}
        mode={mode}
        clean={workingTreeClean}
        showRailToggle={railCollapsed && canSplit}
        files={filteredFiles}
        onShowRail={() => setRailCollapsed(false)}
        onPickFile={setSelectedPath}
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
            onPrev={() => stepFile(-1)}
            onNext={() => stepFile(1)}
          />
        }
      />
    );

  // Design: with no changed files in the working tree, the whole body is one state card.
  const listState = workingTreeListState(mode, snapshot);

  if (listState !== null) {
    return (
      <div ref={containerRef} className="flex h-full min-h-0 flex-col overflow-hidden" data-ui="git-panel">
        {compact ? (
          <GitPanelScopeChips
            sessionId={session.id}
            mode={mode}
            loading={snapshot.loading}
            onScopeChange={selectScope}
            onRefresh={refreshAll}
          />
        ) : null}
        <GitListStateCard
          compact={compact}
          state={listState}
          hasCommits={history.commits.length > 0}
          onBrowseCommits={() => setMode('commit')}
          onRetry={refreshAll}
        />
        <ReviewBar sessionId={session.id} />
      </div>
    );
  }

  return (
    <div ref={containerRef} className="flex h-full min-h-0 flex-col overflow-hidden" data-ui="git-panel">
      <GitPanelHeaderBar
        compact={compact}
        canSplit={canSplit}
        selectedFile={selectedFile}
        selectingCommit={selectingCommit}
        sessionId={session.id}
        mode={mode}
        loading={snapshot.loading}
        onScopeChange={selectScope}
        onRefresh={refreshAll}
      />

      <GitPanelBody
        canSplit={canSplit}
        selectingCommit={selectingCommit}
        selectedFile={selectedFile}
        session={session}
        mode={mode}
        railCollapsed={railCollapsed}
        onToggleRail={() => setRailCollapsed((c) => !c)}
        fileRailNode={fileRailNode}
        diffNode={diffNode}
      />

      <ReviewBar sessionId={session.id} />
    </div>
  );
}
