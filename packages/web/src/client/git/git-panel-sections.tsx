import type { GitPanelFileRow, GitPanelMode } from '@dirijen/web-sdk';
import {
  Button,
  defineSurface,
  EmptyState,
  PanelHeaderBar,
  SegmentedControl,
  Slot,
} from '@dirijen/web-sdk/ui';
import { ArrowCounterClockwise, GitBranch, GitDiff } from '@phosphor-icons/react';
import { PanelStateCard } from '../panels/panel-state-card.tsx';

export const GitPanelScopeChips = defineSurface('git.scopeChips', GitPanelScopeChipsView);

/** Compact-only scope switch with plugin actions and refresh affordance, one row above the changed-file list. */
function GitPanelScopeChipsView({
  sessionId,
  mode,
  loading,
  onScopeChange,
  onRefresh,
}: {
  readonly sessionId: string;
  readonly mode: GitPanelMode;
  readonly loading: boolean;
  readonly onScopeChange: (next: GitPanelMode) => void;
  readonly onRefresh: () => void;
}) {
  return (
    <PanelHeaderBar className="min-h-0">
      <SegmentedControl
        size="xs"
        fullWidth
        aria-label="Changes scope"
        className="min-w-0 flex-1"
        value={mode}
        onValueChange={onScopeChange}
        options={[
          { value: 'uncommitted', label: 'Uncommitted' },
          { value: 'commit', label: 'Commits' },
        ]}
      />
      <div className="flex shrink-0 items-center gap-0.5">
        <Slot id="git.panel.actions" context={{ sessionId }} />
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          responsiveTouch
          onClick={onRefresh}
          loading={loading}
          aria-label="Refresh git status"
          title="Refresh git status and history"
          className="shrink-0 text-muted-foreground hover:text-foreground"
        >
          <ArrowCounterClockwise size={14} aria-hidden="true" />
        </Button>
      </div>
    </PanelHeaderBar>
  );
}

export const GitPanelToolbar = defineSurface('git.toolbar', GitPanelToolbarView);

/** Desktop header: scope segmented control, the session's inspector actions, and refresh. */
function GitPanelToolbarView({
  sessionId,
  mode,
  loading,
  onScopeChange,
  onRefresh,
}: {
  readonly sessionId: string;
  readonly mode: GitPanelMode;
  readonly loading: boolean;
  readonly onScopeChange: (next: GitPanelMode) => void;
  readonly onRefresh: () => void;
}) {
  return (
    <PanelHeaderBar justify="between">
      <SegmentedControl
        size="xs"
        fullWidth
        aria-label="Changes scope"
        className="min-w-0 flex-1"
        value={mode}
        onValueChange={onScopeChange}
        options={[
          { value: 'uncommitted', label: 'Uncommitted' },
          { value: 'commit', label: 'Commits' },
        ]}
      />
      <div className="flex shrink-0 items-center gap-0.5 @[420px]/inspector:gap-1">
        <Slot id="git.panel.actions" context={{ sessionId }} />
        <Button
          type="button"
          variant="ghost"
          size="xs"
          onClick={onRefresh}
          loading={loading}
          aria-label="Refresh git status"
          title="Refresh git status and history"
          className="shrink-0 gap-1 px-1.5 text-muted-foreground hover:text-foreground @[420px]/inspector:px-2"
        >
          <ArrowCounterClockwise size={13} aria-hidden="true" />
          <span className="hidden @[420px]/inspector:inline">Refresh</span>
        </Button>
      </div>
    </PanelHeaderBar>
  );
}

export const GitListStateCard = defineSurface('git.listState', GitListStateCardView);

/** Body shown instead of the file list when the uncommitted working tree has no rows to list. */
function GitListStateCardView({
  compact,
  state,
  hasCommits,
  onBrowseCommits,
  onRetry,
}: {
  readonly compact: boolean;
  readonly state: 'loading' | 'error' | 'empty';
  readonly hasCommits: boolean;
  readonly onBrowseCommits: () => void;
  readonly onRetry: () => void;
}) {
  return (
    <div className={compact ? 'flex flex-1 flex-col' : 'p-3'}>
      {compact && state === 'empty' ? (
        <div
          className="flex flex-1 flex-col items-center justify-center gap-2 px-4 py-8 text-center"
          data-ui="panel-state"
          data-state="empty"
        >
          <GitBranch size={22} className="text-muted-foreground" aria-hidden="true" />
          <p className="text-ui-md font-medium text-foreground">No uncommitted changes.</p>
          <p className="text-ui-xs text-muted-foreground">Working tree clean</p>
          {hasCommits ? (
            <Button
              type="button"
              variant="outline"
              size="xs"
              responsiveTouch
              onClick={onBrowseCommits}
              className="mt-1"
            >
              Browse recent commits
            </Button>
          ) : null}
        </div>
      ) : state === 'loading' ? (
        <PanelStateCard
          kind="loading"
          title="Loading changes"
          description="Comparing the working tree with the last commit."
        />
      ) : state === 'error' ? (
        <PanelStateCard
          kind="error"
          title="Could not read changes"
          description="Retry to load the diff for this session."
          onRetry={onRetry}
        />
      ) : (
        <PanelStateCard
          kind="empty"
          icon={<GitDiff size={20} aria-hidden="true" />}
          title="No changes in this session"
          description="Changed files appear here after the agent edits the working tree."
          action={
            hasCommits ? (
              <Button type="button" variant="outline" size="xs" onClick={onBrowseCommits}>
                Browse recent commits
              </Button>
            ) : undefined
          }
        />
      )}
    </div>
  );
}

/** Watermark shown in the diff pane before a file is picked; offers quick picks from the list. */
export function GitDiffEmptyState({
  workingTreeClean,
  showRailToggle,
  files,
  onShowRail,
  onPickFile,
}: {
  readonly workingTreeClean: boolean;
  readonly showRailToggle: boolean;
  readonly files: readonly GitPanelFileRow[];
  readonly onShowRail: () => void;
  readonly onPickFile: (path: string) => void;
}) {
  return (
    <div className="flex h-full items-center justify-center bg-background p-6">
      <EmptyState
        variant="watermark"
        icon={<GitDiff size={28} aria-hidden="true" />}
        title={workingTreeClean ? 'No diff to display' : 'Select a changed file'}
        action={
          showRailToggle ? (
            <Button type="button" variant="outline" size="sm" onClick={onShowRail}>
              Show changed files
            </Button>
          ) : undefined
        }
        shortcuts={workingTreeClean ? undefined : [{ label: 'Mention file', keys: ['@'] }]}
      >
        {workingTreeClean || files.length === 0 ? null : (
          <div className="mx-auto w-full max-w-xs space-y-0.5">
            {files.slice(0, 3).map((file) => (
              <Button
                key={file.path}
                type="button"
                variant="ghost"
                size="xs"
                data-ui="git-diff-quick-pick"
                data-path={file.path}
                onClick={() => onPickFile(file.path)}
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
  );
}
