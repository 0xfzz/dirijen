import type { Session } from '@dirijen/web-sdk';
import {
  Badge,
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
  IconButton,
  Slot,
  StatusBadge,
  sessionTone,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
  useToast,
} from '@dirijen/web-sdk/ui';
import { copyToClipboard, shortPath } from '@dirijen/web-sdk/ui/format';
import { cn } from '@dirijen/web-sdk/ui/utils';
import {
  ArrowsInSimple,
  ArrowsOutSimple,
  CaretDown,
  Columns,
  DotsThreeVertical,
  FolderSimple,
  GitBranch,
  PencilSimple,
  SidebarSimple,
  Sparkle,
  Trash,
  X,
} from '@phosphor-icons/react';
import { type ReactNode, useEffect, useState } from 'react';
import { useAdapterApi, useSessionApi, useSessionSync } from '../hooks/app-context.tsx';
import type { EventHubStatus } from '../hooks/event-hub.ts';
import { PanelLauncher } from '../panels/panel-launcher.tsx';
import { sessionStateLabel } from '../sidebar/session-title.ts';
import { ThemeControl } from '../theme/theme-control.tsx';
import { useAction } from './controls/action.ts';
import { useAdapterInfo } from './controls/adapter-info.ts';
import { availability, firstReason, idleAvailability } from './controls/capability.ts';
import { ExportDialog, useSessionExport } from './controls/export-control.tsx';
import { RefusalNotice } from './controls/refusal.tsx';
import { RenameDialog } from './controls/rename-dialog.tsx';
import { usePaneActions } from './pane-actions-context.tsx';

export interface SplitCandidate {
  readonly id: string;
  readonly title: string;
  readonly state: Session['state'];
  readonly adapterId: string;
}

interface ThreadHeaderProps {
  readonly session: Session | undefined;
  readonly title: string;
  readonly waitingCount?: number;
  /** False inside individual split-pane cells when workspace chrome owns top controls. */
  readonly showShellControls?: boolean;
  /** Highlight when this pane is the active target for the single composer. */
  readonly isFocusedPane?: boolean;
  /** True when this pane is expanded fullscreen over sibling panes. */
  readonly isMaximizedPane?: boolean;
  /** 1-based slot number shown inside split pane headers to match the composer target strip. */
  readonly paneNumber?: number | undefined;
  readonly onClosePane?: (() => void) | undefined;
  readonly onToggleMaximizePane?: (() => void) | undefined;
  readonly splitCandidates?: readonly SplitCandidate[] | undefined;
}

/** Connection state: silent when live, clear badge only when reconnecting. */
function ConnectionIndicator({ status }: { status: EventHubStatus }) {
  if (status.connected) return null;
  return (
    <StatusBadge tone="warning" pulse title={status.error ?? 'Reconnecting'}>
      Reconnecting
    </StatusBadge>
  );
}

/**
 * A menu entry that can be disabled with its reason shown inside the menu.
 */
function MenuItem({
  icon,
  label,
  hint,
  reason,
  onSelect,
}: {
  icon?: ReactNode;
  label: string;
  hint?: string;
  reason: string | null;
  onSelect: () => void;
}) {
  return (
    <DropdownMenuItem
      disabled={reason !== null}
      onSelect={() => {
        if (reason === null) onSelect();
      }}
    >
      <div className="flex w-full min-w-0 items-start gap-2.5">
        {icon === undefined ? null : (
          <span className="mt-0.5 shrink-0 text-muted-foreground" aria-hidden="true">
            {icon}
          </span>
        )}
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="text-ui-sm">{label}</span>
          {reason !== null ? (
            <span className="text-ui-2xs font-normal text-muted-foreground">{reason}</span>
          ) : hint === undefined ? null : (
            <span className="text-ui-2xs font-normal text-muted-foreground">{hint}</span>
          )}
        </div>
      </div>
    </DropdownMenuItem>
  );
}

/**
 * Main column header: navigation toggle, conversation title + harness context,
 * quiet live/state indicators, conversation menu, inspector toggle, and theme.
 */
export function ThreadHeader({
  session,
  title,
  waitingCount = 0,
  showShellControls = true,
  isFocusedPane = false,
  isMaximizedPane = false,
  paneNumber,
  onClosePane,
  onToggleMaximizePane,
  splitCandidates,
}: ThreadHeaderProps) {
  const {
    status,
    compact: isCompact,
    sessionsOpen,
    activePanel,
    onToggleSessions,
    onTogglePanel,
    onDeleteSession,
    onCreateNamedPane,
    onOpenInPane,
  } = usePaneActions();

  const client = useSessionApi();
  const adapterApi = useAdapterApi();
  const { upsertSession } = useSessionSync();
  const toast = useToast();
  const { adapter } = useAdapterInfo(adapterApi, session?.adapterId);
  const action = useAction();
  const exp = useSessionExport(client, session?.id);
  const [renameOpen, setRenameOpen] = useState(false);

  // Surface transient action confirmations as toasts instead of layout-shifting strips.
  useEffect(() => {
    if (action.note !== null) toast.push(action.note, 'success');
  }, [action.note, toast]);

  const idle = idleAvailability(session?.state ?? 'idle');
  const forkReason =
    availability(adapter, 'fork').reason ??
    (session?.nativeId === null
      ? 'No native id yet — run one turn first: a fork branches a conversation that exists.'
      : null);
  const compactReason = firstReason(availability(adapter, 'compact'), idle);
  const archived = session?.archived === true;

  const fork = (): void => {
    if (session === undefined) return;
    action.run(async () => {
      const created = await client.fork(session.id, {});
      upsertSession(created);
      return `Forked into ${created.id}.`;
    });
  };

  const compact = (): void => {
    if (session === undefined) return;
    action.run(async () => {
      await client.compact(session.id);
      return 'Compaction requested.';
    });
  };

  const archive = (): void => {
    if (session === undefined) return;
    action.run(async () => {
      const updated = await client.archive(session.id, { archived: !archived });
      upsertSession(updated);
      return archived ? 'Restored to the live list.' : 'Archived — history kept.';
    });
  };

  const copyPath = (): void => {
    if (session === undefined) return;
    void copyToClipboard(session.cwd).then((ok) => {
      if (ok) toast.push('Copied folder path.', 'info');
    });
  };

  const activeTurn = session?.state === 'working' || session?.state === 'starting';
  const showStateBadge = session !== undefined && session.state !== 'idle';
  const compactSplitCell = isCompact && !showShellControls && !isMaximizedPane;
  const effectiveCreateNamedPane = showShellControls ? onCreateNamedPane : undefined;
  const effectiveSplitWithSession = showShellControls ? onOpenInPane : undefined;
  const effectiveToggleMaximize = showShellControls ? undefined : onToggleMaximizePane;
  const effectiveClosePane = showShellControls ? undefined : onClosePane;

  return (
    <>
      <header
        className={cn(
          'flex shrink-0 items-center gap-1.5 @[440px]/thread:gap-2 overflow-hidden border-b border-border bg-background px-2 @[440px]/thread:px-3',
          compactSplitCell ? cn('h-9', isFocusedPane ? 'bg-brand-soft' : '') : 'h-12',
          // In a split, the focused pane's header carries a brand wash so the active
          // column is readable before you reach its ring or badge.
          !compactSplitCell && !showShellControls && isFocusedPane ? 'border-b-brand/40 bg-brand-soft' : '',
        )}
      >
        {showShellControls && onToggleSessions !== undefined ? (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                variant={sessionsOpen ? 'secondary' : 'ghost'}
                size="xs"
                aria-label={sessionsOpen ? 'Hide conversations' : 'Show conversations'}
                onClick={onToggleSessions}
                className={cn(
                  'size-8 shrink-0 gap-1.5 px-0 @[520px]/thread:h-7 @[520px]/thread:w-auto @[520px]/thread:px-2',
                  sessionsOpen ? 'text-foreground' : 'text-muted-foreground hover:text-foreground',
                )}
              >
                <SidebarSimple size={15} aria-hidden="true" />
                <span className="hidden @[520px]/thread:inline">Chats</span>
              </Button>
            </TooltipTrigger>
            <TooltipContent>
              {sessionsOpen ? 'Hide conversations (⌘B)' : 'Show conversations (⌘B)'}
            </TooltipContent>
          </Tooltip>
        ) : null}

        <div className="min-w-0 flex-1 overflow-hidden pl-0.5">
          {session === undefined ? (
            <h1 className="m-0 truncate text-ui-lg font-semibold leading-tight text-foreground">{title}</h1>
          ) : (
            <div className="group/title flex max-w-full min-w-0 items-center gap-1.5 overflow-hidden">
              {paneNumber !== undefined && !showShellControls ? (
                <span
                  data-ui="pane-number-badge"
                  className={cn(
                    'inline-flex h-4.5 min-w-4.5 shrink-0 items-center justify-center rounded px-1 font-mono text-ui-2xs font-semibold tabular-nums',
                    isFocusedPane
                      ? 'bg-brand text-brand-foreground'
                      : 'border border-border bg-muted/50 text-muted-foreground',
                  )}
                >
                  {paneNumber}
                </span>
              ) : null}
              <h1
                className={cn(
                  'm-0 flex min-w-0 flex-1 items-center overflow-hidden font-semibold leading-tight',
                  compactSplitCell ? 'text-ui-sm' : 'text-ui-lg',
                )}
              >
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  onClick={() => setRenameOpen(true)}
                  title="Click to rename conversation"
                  className={cn(
                    'h-auto min-h-0 min-w-0 max-w-full shrink overflow-hidden justify-start p-0 text-left font-semibold leading-tight text-foreground hover:bg-transparent group-hover/title:underline',
                    compactSplitCell ? 'text-ui-sm' : 'text-ui-lg',
                  )}
                >
                  <span className="truncate">{title}</span>
                </Button>
              </h1>
            </div>
          )}
          {session === undefined || compactSplitCell ? null : (
            <div className="flex min-w-0 max-w-full items-center gap-1 overflow-hidden text-ui-2xs text-muted-foreground">
              <span className="min-w-0 truncate font-medium text-foreground">{session.adapterId}</span>
              <span aria-hidden="true" className="shrink-0">
                ·
              </span>
              <Button
                type="button"
                variant="ghost"
                size="xs"
                onClick={copyPath}
                title={`Copy folder path: ${session.cwd}`}
                className="h-auto min-h-0 min-w-0 max-w-full flex-1 shrink overflow-hidden justify-start gap-1 p-0 font-mono text-ui-2xs font-normal text-muted-foreground hover:bg-transparent hover:text-foreground"
              >
                <FolderSimple size={11} className="shrink-0" aria-hidden="true" />
                <span className="min-w-0 truncate">{shortPath(session.cwd)}</span>
              </Button>
            </div>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-0.5 @[440px]/thread:gap-1">
          <Slot
            id="thread.header.right"
            context={{ session, title, busy: activeTurn, waitingCount }}
            className="flex items-center gap-1"
          />
          {showStateBadge ? (
            <StatusBadge
              tone={sessionTone(session.state)}
              pulse={activeTurn}
              className="hidden @[500px]/thread:inline-flex"
            >
              {sessionStateLabel(session.state)}
            </StatusBadge>
          ) : null}

          <span className={status.connected ? 'hidden @[560px]/thread:inline-flex' : 'inline-flex'}>
            {showShellControls ? <ConnectionIndicator status={status} /> : null}
          </span>

          {!showShellControls && isFocusedPane && !compactSplitCell ? (
            <Badge
              variant="brand"
              size="status"
              data-ui="pane-focused-badge"
              className="hidden @[360px]/thread:inline-flex"
            >
              Active
            </Badge>
          ) : null}

          {session === undefined ? null : (
            <DropdownMenu>
              <Tooltip>
                <TooltipTrigger asChild>
                  <DropdownMenuTrigger asChild>
                    <Button
                      type="button"
                      variant="ghost"
                      size="xs"
                      aria-label="Conversation actions"
                      data-ui="conversation-actions-trigger"
                      className={cn(
                        'gap-1 px-0 text-muted-foreground @[460px]/thread:h-7 @[460px]/thread:w-auto @[460px]/thread:px-2 hover:text-foreground',
                        compactSplitCell ? 'size-6' : 'size-8',
                      )}
                    >
                      <DotsThreeVertical
                        size={15}
                        weight="bold"
                        className="@[460px]/thread:hidden"
                        aria-hidden="true"
                      />
                      <span className="hidden @[460px]/thread:inline">Actions</span>
                      <CaretDown size={11} className="hidden @[460px]/thread:inline" aria-hidden="true" />
                    </Button>
                  </DropdownMenuTrigger>
                </TooltipTrigger>
                <TooltipContent>Conversation &amp; pane actions</TooltipContent>
              </Tooltip>
              <DropdownMenuContent align="end" className="w-[min(18rem,calc(100vw-16px))]">
                <DropdownMenuItem onSelect={() => setRenameOpen(true)}>
                  <div className="flex items-start gap-2.5">
                    <PencilSimple
                      size={14}
                      className="mt-0.5 shrink-0 text-muted-foreground"
                      aria-hidden="true"
                    />
                    <div className="flex flex-col gap-0.5">
                      <span className="text-ui-sm">Rename conversation…</span>
                      <span className="text-ui-2xs font-normal text-muted-foreground">
                        Give this chat a custom name
                      </span>
                    </div>
                  </div>
                </DropdownMenuItem>
                {effectiveToggleMaximize !== undefined ||
                (showShellControls &&
                  (effectiveCreateNamedPane !== undefined ||
                    (effectiveSplitWithSession !== undefined &&
                      splitCandidates !== undefined &&
                      splitCandidates.length > 0))) ? (
                  <>
                    <DropdownMenuSeparator />
                    {effectiveToggleMaximize !== undefined ? (
                      <DropdownMenuItem data-ui="pane-fullscreen-toggle" onSelect={effectiveToggleMaximize}>
                        {isMaximizedPane ? (
                          <ArrowsInSimple
                            size={14}
                            className="shrink-0 text-muted-foreground"
                            aria-hidden="true"
                          />
                        ) : (
                          <ArrowsOutSimple
                            size={14}
                            className="shrink-0 text-muted-foreground"
                            aria-hidden="true"
                          />
                        )}
                        <span className="text-ui-sm">
                          {isMaximizedPane ? 'Restore split panes' : 'Expand pane fullscreen'}
                        </span>
                      </DropdownMenuItem>
                    ) : null}
                    {showShellControls && effectiveCreateNamedPane !== undefined ? (
                      <DropdownMenuItem data-ui="new-pane-trigger" onSelect={effectiveCreateNamedPane}>
                        <Columns size={14} className="shrink-0 text-muted-foreground" aria-hidden="true" />
                        <span className="text-ui-sm">New pane…</span>
                      </DropdownMenuItem>
                    ) : showShellControls &&
                      effectiveSplitWithSession !== undefined &&
                      splitCandidates !== undefined &&
                      splitCandidates.length > 0 ? (
                      <DropdownMenuSub>
                        <DropdownMenuSubTrigger data-ui="split-pane-trigger">
                          <Columns size={14} className="shrink-0 text-muted-foreground" aria-hidden="true" />
                          <span className="text-ui-sm">Add to pane…</span>
                        </DropdownMenuSubTrigger>
                        <DropdownMenuSubContent className="max-h-72 w-60 overflow-y-auto">
                          {splitCandidates.map((candidate) => (
                            <DropdownMenuItem
                              key={candidate.id}
                              onSelect={() => effectiveSplitWithSession(candidate.id)}
                            >
                              <div className="flex min-w-0 flex-1 items-center gap-2">
                                <span className="min-w-0 flex-1 truncate text-ui-sm">{candidate.title}</span>
                                <span className="shrink-0 font-mono text-ui-2xs text-muted-foreground">
                                  {candidate.adapterId}
                                </span>
                              </div>
                            </DropdownMenuItem>
                          ))}
                        </DropdownMenuSubContent>
                      </DropdownMenuSub>
                    ) : null}
                  </>
                ) : null}
                <DropdownMenuSeparator />
                <MenuItem
                  icon={<GitBranch size={14} />}
                  label="Duplicate from here (Fork)"
                  hint="Start a new chat branch keeping this history"
                  reason={forkReason}
                  onSelect={fork}
                />
                <MenuItem
                  icon={<Sparkle size={14} />}
                  label="Summarize older messages (Compact)"
                  hint="Free up memory without losing context"
                  reason={compactReason}
                  onSelect={compact}
                />
                <DropdownMenuSeparator />
                <DropdownMenuSub>
                  <DropdownMenuSubTrigger>
                    <span className="text-ui-sm">Export conversation…</span>
                  </DropdownMenuSubTrigger>
                  <DropdownMenuSubContent className="w-40">
                    <DropdownMenuItem onSelect={() => exp.load('json')}>
                      <span className="text-ui-sm">JSON…</span>
                    </DropdownMenuItem>
                    <DropdownMenuItem onSelect={() => exp.load('markdown')}>
                      <span className="text-ui-sm">Markdown…</span>
                    </DropdownMenuItem>
                  </DropdownMenuSubContent>
                </DropdownMenuSub>
                <DropdownMenuSeparator />
                <MenuItem
                  label={archived ? 'Restore to active list' : 'Archive'}
                  hint={
                    archived ? 'Move back into your active chats' : 'Hide from active list without deleting'
                  }
                  reason={null}
                  onSelect={archive}
                />
                {onDeleteSession === undefined ? null : (
                  <DropdownMenuItem variant="destructive" onSelect={() => onDeleteSession(session)}>
                    <Trash size={14} className="shrink-0" aria-hidden="true" />
                    <span className="text-ui-sm">Delete permanently…</span>
                  </DropdownMenuItem>
                )}
              </DropdownMenuContent>
            </DropdownMenu>
          )}

          {showShellControls && onTogglePanel !== undefined ? (
            <PanelLauncher
              hasSession={session !== undefined}
              activePanel={activePanel}
              waitingCount={waitingCount}
              compact={isCompact}
              onToggle={onTogglePanel}
            />
          ) : null}

          {showShellControls ? (
            <ThemeControl
              labelClassName="hidden @[580px]/thread:inline"
              triggerClassName="@[580px]/thread:h-7 @[580px]/thread:w-auto @[580px]/thread:px-2"
            />
          ) : null}

          {effectiveClosePane === undefined ? null : (
            <Tooltip>
              <TooltipTrigger asChild>
                <IconButton
                  label={`Close pane (${title})`}
                  size="icon-sm"
                  data-ui="close-pane"
                  onClick={effectiveClosePane}
                  className={cn(
                    'text-muted-foreground hover:text-foreground',
                    compactSplitCell ? 'size-6' : 'size-7',
                  )}
                >
                  <X size={13} aria-hidden="true" />
                </IconButton>
              </TooltipTrigger>
              <TooltipContent>Close pane</TooltipContent>
            </Tooltip>
          )}
        </div>
      </header>

      {session === undefined ? null : (
        <>
          {action.refusal !== null || exp.refusal !== null ? (
            <div className="shrink-0 border-b border-border bg-background px-3 py-2">
              <RefusalNotice refusal={action.refusal ?? exp.refusal} />
            </div>
          ) : null}
          <RenameDialog
            key={session.id}
            client={client}
            session={session}
            open={renameOpen}
            onOpenChange={setRenameOpen}
            onRenamed={(updated) => toast.push(`Renamed to “${updated.title ?? ''}”.`, 'success')}
          />
          <ExportDialog
            session={session}
            format={exp.format}
            text={exp.text}
            open={exp.open}
            onOpenChange={exp.setOpen}
            onCopy={exp.copy}
          />
        </>
      )}
    </>
  );
}
