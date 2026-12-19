import type { Session, SessionGitContext } from '@dirijen/web-sdk';
import { Button, IconButton, Popover, PopoverContent, PopoverTrigger, useToast } from '@dirijen/web-sdk/ui';
import { copyToClipboard, folderName } from '@dirijen/web-sdk/ui/format';
import { cn } from '@dirijen/web-sdk/ui/utils';
import { ArrowsClockwise, Copy, FolderSimple, GitBranch } from '@phosphor-icons/react';
import {
  formatGitBranchLabel,
  formatGitStatusTokens,
  useSessionGitContext,
} from '../hooks/use-git-context.ts';

interface SessionCwdContextBarProps {
  readonly session: Session;
  readonly compact?: boolean | undefined;
}

export interface SessionCwdContextBarViewProps {
  readonly cwd: string;
  readonly gitContext: SessionGitContext | null | undefined;
  readonly compact?: boolean | undefined;
  readonly onRefresh?: (() => void) | undefined;
}

/**
 * Pure presentation layer for the directory/git context bar. The hook-connected
 * `SessionCwdContextBar` below delegates here so gallery, plugins and tests can
 * render the exact production UI with deterministic fixtures.
 */
export function SessionCwdContextBarView({
  cwd,
  gitContext,
  compact = false,
  onRefresh,
}: SessionCwdContextBarViewProps) {
  const toast = useToast();

  const branchLabel = formatGitBranchLabel(gitContext ?? undefined);
  const statusTokens = formatGitStatusTokens(gitContext ?? undefined);
  const shaToken = statusTokens.find((token) => token.startsWith('@'));
  const priorityTokens = statusTokens.filter((token) => !token.startsWith('@'));

  const copyText = (value: string, label: string): void => {
    void copyToClipboard(value).then((ok) => {
      if (ok) toast.push(`Copied ${label}.`, 'info');
    });
  };

  const dirtyCount = gitContext?.changedCount ?? 0;
  const ahead = gitContext?.ahead ?? 0;
  const behind = gitContext?.behind ?? 0;

  return (
    <div
      data-ui="session-cwd-context"
      className="flex min-w-0 max-w-full items-center gap-1.5 text-ui-2xs text-muted-foreground"
    >
      <Button
        type="button"
        variant="ghost"
        size="xs"
        data-ui="session-cwd-path"
        onClick={() => copyText(cwd, 'folder path')}
        title={`Copy folder path: ${cwd}`}
        className="h-4 min-h-0 min-w-8 shrink justify-start gap-1 overflow-hidden rounded px-0.5 py-0 font-mono text-ui-2xs font-normal text-muted-foreground/85 coarse:before:-inset-x-[6px] coarse:before:-inset-y-[14px] hover:bg-muted/50 hover:text-foreground"
      >
        <FolderSimple size={11} className="shrink-0 text-muted-foreground/80" aria-hidden="true" />
        <span className="min-w-0 truncate">{folderName(cwd)}</span>
      </Button>

      {branchLabel !== null ? (
        <>
          <span aria-hidden="true" className="shrink-0 text-muted-foreground/45">
            ·
          </span>
          <Popover>
            <PopoverTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="xs"
                data-ui="session-git-branch"
                aria-label={`Git branch ${branchLabel}`}
                title={[
                  `Branch: ${branchLabel}`,
                  gitContext?.upstream ? `Upstream: ${gitContext.upstream}` : null,
                  dirtyCount > 0 ? `${dirtyCount} uncommitted change(s)` : 'Working tree clean',
                  gitContext?.relativeSubdir ? `Subfolder: ${gitContext.relativeSubdir}` : null,
                  'Click for full directory & git details',
                ]
                  .filter(Boolean)
                  .join(' · ')}
                className="h-4 min-h-0 min-w-0 max-w-[55%] shrink justify-start gap-1 overflow-hidden rounded bg-muted/45 px-1.5 py-0 font-mono text-ui-2xs font-normal text-foreground/90 coarse:before:-inset-y-[14px] hover:bg-muted/80 hover:text-foreground"
              >
                <GitBranch size={11} className="shrink-0 text-brand" aria-hidden="true" />
                <span className="min-w-8 max-w-full shrink truncate font-medium">{branchLabel}</span>
                {compact ? null : (
                  <>
                    {priorityTokens.length > 0 ? (
                      <span
                        data-ui="session-git-tokens"
                        className="hidden shrink-0 items-center gap-1 text-muted-foreground/80 @[460px]/thread:inline-flex short-landscape:hidden"
                      >
                        {priorityTokens.map((token) => (
                          <span
                            key={token}
                            className={cn(token.endsWith('*') ? 'font-medium text-warning' : '')}
                          >
                            {token}
                          </span>
                        ))}
                      </span>
                    ) : dirtyCount > 0 ? (
                      <span className="shrink-0 font-medium text-warning">{`${dirtyCount}*`}</span>
                    ) : null}
                    {shaToken !== undefined ? (
                      <span
                        data-ui="session-git-sha"
                        className="hidden shrink-0 font-mono text-muted-foreground/70 @[640px]/thread:inline short-landscape:hidden"
                      >
                        {shaToken}
                      </span>
                    ) : null}
                  </>
                )}
              </Button>
            </PopoverTrigger>
            <PopoverContent
              align="start"
              sideOffset={6}
              data-ui="session-git-popover"
              className="w-[min(24rem,calc(100vw-16px))] space-y-2.5 p-3"
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-ui-xs font-semibold text-foreground">
                  <GitBranch size={13} className="shrink-0 text-brand" aria-hidden="true" />
                  <span>Directory &amp; Git Context</span>
                </div>
                <IconButton
                  label="Refresh git status"
                  size="icon-sm"
                  onClick={onRefresh ?? (() => {})}
                  className="size-6 rounded-md text-muted-foreground touch-or-compact:size-9 hover:text-foreground"
                >
                  <ArrowsClockwise size={12} aria-hidden="true" />
                </IconButton>
              </div>

              <dl className="m-0 space-y-2 text-ui-xs">
                <div className="space-y-0.5">
                  <div className="flex items-center justify-between gap-2">
                    <dt className="text-ui-2xs font-medium text-muted-foreground">Working directory</dt>
                    <Button
                      type="button"
                      variant="ghost"
                      size="xs"
                      onClick={() => copyText(cwd, 'folder path')}
                      className="h-5 gap-1 px-1.5 text-ui-2xs text-muted-foreground coarse:before:hidden touch-or-compact:min-h-11 hover:text-foreground"
                    >
                      <Copy size={11} aria-hidden="true" />
                      <span>Copy</span>
                    </Button>
                  </div>
                  <dd className="m-0 rounded bg-muted/45 px-2 py-1 font-mono text-ui-2xs break-all text-foreground">
                    {cwd}
                  </dd>
                </div>

                {gitContext?.repoRoot && gitContext.relativeSubdir ? (
                  <div className="grid grid-cols-1 gap-1.5 rounded bg-muted/30 px-2 py-1.5">
                    <div>
                      <dt className="text-ui-2xs text-muted-foreground">Repository root</dt>
                      <dd className="m-0 font-mono text-ui-2xs break-all text-foreground">
                        {gitContext.repoRoot}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-ui-2xs text-muted-foreground">Relative subfolder</dt>
                      <dd className="m-0 font-mono text-ui-2xs break-all text-foreground">
                        {gitContext.relativeSubdir}
                      </dd>
                    </div>
                  </div>
                ) : null}

                <div className="grid grid-cols-2 gap-2 pt-0.5">
                  <div className="min-w-0">
                    <div className="flex items-center justify-between gap-1">
                      <dt className="text-ui-2xs text-muted-foreground">Branch</dt>
                      {gitContext?.branch ? (
                        <Button
                          type="button"
                          variant="ghost"
                          size="xs"
                          aria-label="Copy branch name"
                          onClick={() => copyText(gitContext.branch ?? '', 'branch name')}
                          className="h-4 px-1 text-ui-2xs text-muted-foreground coarse:before:hidden touch-or-compact:h-11 touch-or-compact:w-11 touch-or-compact:p-0 hover:text-foreground"
                        >
                          <Copy size={10} aria-hidden="true" />
                        </Button>
                      ) : null}
                    </div>
                    <dd className="m-0 truncate font-mono text-ui-xs font-medium text-foreground">
                      {branchLabel}
                    </dd>
                  </div>

                  <div className="min-w-0">
                    <dt className="text-ui-2xs text-muted-foreground">HEAD commit</dt>
                    <dd className="m-0 font-mono text-ui-xs text-foreground">
                      {gitContext?.headShortSha ?? (gitContext?.unborn ? 'Initial (no commits)' : '—')}
                    </dd>
                  </div>

                  <div className="min-w-0">
                    <dt className="text-ui-2xs text-muted-foreground">Working tree</dt>
                    <dd
                      className={cn(
                        'm-0 text-ui-xs font-medium',
                        dirtyCount > 0 ? 'text-warning' : 'text-foreground',
                      )}
                    >
                      {dirtyCount > 0
                        ? `${dirtyCount} uncommitted ${dirtyCount === 1 ? 'file' : 'files'}`
                        : 'Clean'}
                    </dd>
                  </div>

                  <div className="min-w-0">
                    <dt className="text-ui-2xs text-muted-foreground">Worktree</dt>
                    <dd className="m-0 text-ui-xs text-foreground">
                      {gitContext?.isLinkedWorktree ? 'Linked worktree' : 'Primary worktree'}
                    </dd>
                  </div>
                </div>

                {gitContext?.upstream ? (
                  <div className="border-t border-border/60 pt-1.5">
                    <dt className="text-ui-2xs text-muted-foreground">Upstream tracking</dt>
                    <dd className="m-0 flex flex-wrap items-center gap-1.5 font-mono text-ui-2xs text-foreground">
                      <span>{gitContext.upstream}</span>
                      {ahead > 0 || behind > 0 ? (
                        <span className="text-muted-foreground">
                          {`(${[ahead > 0 ? `${ahead} ahead` : null, behind > 0 ? `${behind} behind` : null].filter(Boolean).join(', ')})`}
                        </span>
                      ) : (
                        <span className="text-muted-foreground">(up to date)</span>
                      )}
                    </dd>
                  </div>
                ) : null}
              </dl>
            </PopoverContent>
          </Popover>
        </>
      ) : null}
    </div>
  );
}

/** Hook-connected adapter used by production thread headers. */
export function SessionCwdContextBar({ session, compact = false }: SessionCwdContextBarProps) {
  const { gitContext, refresh } = useSessionGitContext(session);
  return (
    <SessionCwdContextBarView
      cwd={session.cwd}
      gitContext={gitContext ?? null}
      compact={compact}
      onRefresh={refresh}
    />
  );
}
