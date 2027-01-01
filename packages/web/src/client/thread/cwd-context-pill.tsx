import type { Session, SessionGitContext } from '@dirijen/web-sdk';
import {
  Button,
  defineSurface,
  FactList,
  IconButton,
  Popover,
  PopoverContent,
  PopoverTrigger,
  useToast,
} from '@dirijen/web-sdk/ui';
import { copyToClipboard, folderName } from '@dirijen/web-sdk/ui/format';
import { cn } from '@dirijen/web-sdk/ui/utils';
import { ArrowsClockwise, FolderSimple, GitBranch } from '@phosphor-icons/react';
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

export const SessionCwdContextBarView = defineSurface('thread.cwdBar', SessionCwdContextBarViewView);

/**
 * Pure presentation layer for the directory/git context bar. The hook-connected
 * `SessionCwdContextBar` below delegates here so gallery, plugins and tests can
 * render the exact production UI with deterministic fixtures.
 */
function SessionCwdContextBarViewView({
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
      className="flex min-w-0 max-w-full items-center gap-1.5 text-ui-xs text-muted-foreground"
    >
      <Button
        type="button"
        variant="ghost"
        size="2xs"
        data-ui="session-cwd-path"
        onClick={() => copyText(cwd, 'folder path')}
        title={`Copy folder path: ${cwd}`}
        className="min-w-8 shrink justify-start gap-1 overflow-hidden type-identifier text-muted-foreground hover:bg-muted/50 hover:text-foreground"
      >
        <FolderSimple size={11} className="shrink-0 text-muted-foreground/80" aria-hidden="true" />
        <span className="min-w-0 truncate">{folderName(cwd)}</span>
      </Button>

      {branchLabel !== null ? (
        <>
          <span aria-hidden="true" className="shrink-0 text-muted-foreground">
            ·
          </span>
          <Popover>
            <PopoverTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="2xs"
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
                className="min-w-0 max-w-11/20 shrink justify-start gap-1 overflow-hidden px-1 type-identifier text-muted-foreground hover:bg-muted/50 hover:text-foreground"
              >
                <GitBranch size={11} className="shrink-0 opacity-75" aria-hidden="true" />
                <span className="min-w-8 max-w-full shrink truncate">{branchLabel}</span>
                {compact ? null : (
                  <>
                    {priorityTokens.length > 0 ? (
                      <span
                        data-ui="session-git-tokens"
                        className="hidden shrink-0 items-center gap-1 text-muted-foreground @[460px]/thread:inline-flex short-landscape:hidden"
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
                        className="hidden shrink-0 type-identifier text-muted-foreground @[640px]/thread:inline short-landscape:hidden"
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
              className="w-96 popover-max-w-sm space-y-2.5 p-3"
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

              <FactList
                density="compact"
                items={[
                  { label: 'Working directory', value: cwd, copyable: true },
                  ...(gitContext?.repoRoot && gitContext.relativeSubdir
                    ? [
                        { label: 'Repository root', value: gitContext.repoRoot, copyable: true },
                        { label: 'Relative subfolder', value: gitContext.relativeSubdir, copyable: true },
                      ]
                    : []),
                  { label: 'Branch', value: branchLabel },
                  {
                    label: 'HEAD commit',
                    value: gitContext?.headShortSha ?? (gitContext?.unborn ? 'Initial (no commits)' : '—'),
                    // Only the short SHA is an identifier; the fallbacks are prose.
                    mono: gitContext?.headShortSha !== undefined,
                  },
                  {
                    label: 'Working tree',
                    value:
                      dirtyCount > 0
                        ? `${dirtyCount} uncommitted ${dirtyCount === 1 ? 'file' : 'files'}`
                        : 'Clean',
                    mono: false,
                  },
                  {
                    label: 'Worktree',
                    value: gitContext?.isLinkedWorktree ? 'Linked worktree' : 'Primary worktree',
                    mono: false,
                  },
                  ...(gitContext?.upstream
                    ? [
                        {
                          label: 'Upstream tracking',
                          value: `${gitContext.upstream}${
                            ahead > 0 || behind > 0
                              ? ` (${[ahead > 0 ? `${ahead} ahead` : null, behind > 0 ? `${behind} behind` : null].filter(Boolean).join(', ')})`
                              : ' (up to date)'
                          }`,
                        },
                      ]
                    : []),
                ]}
              />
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
