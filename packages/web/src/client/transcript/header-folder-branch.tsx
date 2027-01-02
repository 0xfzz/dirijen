import type { Session, SessionGitContext } from '@dirijen/web-sdk';
import { defineSurface } from '@dirijen/web-sdk/ui';
import { folderName } from '@dirijen/web-sdk/ui/format';
import { cn } from '@dirijen/web-sdk/ui/utils';
import { FolderSimple, GitBranch } from '@phosphor-icons/react';
import { formatGitBranchLabel, useSessionGitContext } from '../hooks/use-git-context.ts';

/**
 * Plain sans folder and branch line for the conversation header. The worktree
 * hash, dirty count and ahead/behind tokens stay in the git surfaces; the header
 * only names where the conversation runs.
 */
function HeaderFolderBranchView({
  cwd,
  branchLabel,
  className,
  plain = false,
}: {
  readonly cwd: string;
  readonly branchLabel: string | null;
  readonly className?: string | undefined;
  /** Split-pane headers: "folder · branch" as one line of text, without the icons. */
  readonly plain?: boolean | undefined;
}) {
  if (plain) {
    const text = branchLabel === null ? folderName(cwd) : `${folderName(cwd)} · ${branchLabel}`;
    return (
      <div
        data-ui="header-folder-branch"
        title={cwd}
        className={cn('min-w-0 max-w-full truncate type-identifier text-subtle-foreground', className)}
      >
        {text}
      </div>
    );
  }
  return (
    <div
      data-ui="header-folder-branch"
      className={cn(
        'flex min-w-0 max-w-full items-center gap-2 type-identifier text-subtle-foreground',
        className,
      )}
    >
      <span className="flex min-w-0 shrink items-center gap-1" title={cwd}>
        <FolderSimple size={11.5} className="shrink-0" aria-hidden="true" />
        <span className="min-w-0 truncate">{folderName(cwd)}</span>
      </span>
      {branchLabel === null ? null : (
        <span className="flex min-w-0 shrink items-center gap-1">
          <GitBranch size={11.5} className="shrink-0" aria-hidden="true" />
          <span className="min-w-0 truncate">{branchLabel}</span>
        </span>
      )}
    </div>
  );
}

export const HeaderFolderBranch = defineSurface('thread.folderBranch', HeaderFolderBranchBody);

/** The folder and branch itself; plugins replace or wrap it as `thread.cwdBar`. */
const ThreadCwdBar = defineSurface('thread.cwdBar', ThreadCwdBarView);

function ThreadCwdBarView({
  cwd,
  gitContext,
  compact = false,
  className,
}: {
  readonly cwd: string;
  readonly gitContext: SessionGitContext | null | undefined;
  /** Split-pane headers: one line of text, without the icons. */
  readonly compact?: boolean | undefined;
  /** Re-reads the git state; absent when the caller supplied `gitContext`. */
  readonly onRefresh?: (() => void) | undefined;
  readonly className?: string | undefined;
}) {
  return (
    <HeaderFolderBranchView
      cwd={cwd}
      branchLabel={formatGitBranchLabel(gitContext ?? undefined)}
      className={className}
      plain={compact}
    />
  );
}

/** Git-aware header line; takes git context from the hook when the caller has none. */
function HeaderFolderBranchBody({
  session,
  gitContext,
  className,
  plain,
}: {
  readonly session: Session;
  readonly gitContext: SessionGitContext | null | undefined;
  readonly className?: string | undefined;
  readonly plain?: boolean | undefined;
}) {
  if (gitContext === undefined)
    return <ConnectedHeaderFolderBranch session={session} className={className} plain={plain} />;
  return <ThreadCwdBar cwd={session.cwd} gitContext={gitContext} compact={plain} className={className} />;
}

function ConnectedHeaderFolderBranch({
  session,
  className,
  plain,
}: {
  readonly session: Session;
  readonly className?: string | undefined;
  readonly plain?: boolean | undefined;
}) {
  const { gitContext, refresh } = useSessionGitContext(session);
  return (
    <ThreadCwdBar
      cwd={session.cwd}
      gitContext={gitContext}
      compact={plain}
      onRefresh={refresh}
      className={className}
    />
  );
}
