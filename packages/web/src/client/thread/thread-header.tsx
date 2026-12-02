import {
  CaretDown,
  DotsThreeVertical,
  FolderSimple,
  GitBranch,
  PencilSimple,
  SidebarSimple,
  Sparkle,
  Trash,
} from '@phosphor-icons/react';
import { type ReactNode, useEffect, useState } from 'react';
import { IconButton } from '@/components/icon-button.tsx';
import { StatusBadge, StatusDot, sessionTone } from '@/components/status-badge.tsx';
import { useToast } from '@/components/toast-provider.tsx';
import { Button } from '@/components/ui/button.tsx';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu.tsx';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip.tsx';
import { cn } from '@/lib/utils.ts';
import type { Session } from '../../shared/api.ts';
import { useAdapterApi, useSessionApi, useSessionSync } from '../hooks/app-context.tsx';
import type { EventHubStatus } from '../hooks/event-hub.ts';
import { copyToClipboard, shortPath } from '../lib/format.ts';
import { ThemeControl } from '../theme/theme-control.tsx';
import { useAction } from './controls/action.ts';
import { useAdapterInfo } from './controls/adapter-info.ts';
import { availability, firstReason, idleAvailability } from './controls/capability.ts';
import { ExportDialog, useSessionExport } from './controls/export-control.tsx';
import { RefusalNotice } from './controls/refusal.tsx';
import { RenameDialog } from './controls/rename-dialog.tsx';
import { PanelLauncher } from './panel-launcher.tsx';
import type { RightPanelId } from './panel-pins.ts';
import { sessionStateLabel } from './session-title.ts';

interface ThreadHeaderProps {
  session: Session | undefined;
  title: string;
  status: EventHubStatus;
  waitingCount?: number;
  compact?: boolean;
  sessionsOpen?: boolean;
  activePanel?: RightPanelId | null | undefined;
  onToggleSessions?: (() => void) | undefined;
  onTogglePanel?: ((panel: RightPanelId) => void) | undefined;
  onDelete?: ((session: Session) => void) | undefined;
}

/** Connection state: quiet dot when live, clear badge only when reconnecting. */
function ConnectionIndicator({ status }: { status: EventHubStatus }) {
  if (status.connected) {
    return (
      <Tooltip>
        <TooltipTrigger asChild>
          <span
            title={`Live · seq ${status.lastSeq}`}
            className="inline-flex size-6 items-center justify-center rounded-md text-muted-foreground"
          >
            <StatusDot tone="success" />
            <span className="sr-only">{`Live stream connected (seq ${status.lastSeq})`}</span>
          </span>
        </TooltipTrigger>
        <TooltipContent>{`Live · seq ${status.lastSeq}`}</TooltipContent>
      </Tooltip>
    );
  }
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
  status,
  waitingCount = 0,
  compact: isCompact = false,
  sessionsOpen = false,
  activePanel = null,
  onToggleSessions,
  onTogglePanel,
  onDelete,
}: ThreadHeaderProps) {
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

  return (
    <>
      <header className="flex h-12 shrink-0 items-center gap-1.5 @[440px]/thread:gap-2 overflow-hidden border-b border-border bg-background px-2 @[440px]/thread:px-3">
        {onToggleSessions === undefined ? null : (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                variant={sessionsOpen ? 'secondary' : 'ghost'}
                size="xs"
                aria-label={sessionsOpen ? 'Hide conversations' : 'Show conversations'}
                onClick={onToggleSessions}
                className={cn(
                  'size-8 shrink-0 gap-1.5 px-0 touch-or-compact:min-h-8 touch-or-compact:min-w-8 @[520px]/thread:h-7 @[520px]/thread:w-auto @[520px]/thread:px-2',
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
        )}

        <div className="min-w-0 flex-1 overflow-hidden pl-0.5">
          {session === undefined ? (
            <h1 className="m-0 truncate text-ui-lg font-semibold leading-tight text-foreground">{title}</h1>
          ) : (
            <div className="group/title flex max-w-full min-w-0 items-center gap-1 overflow-hidden">
              <h1 className="m-0 flex min-w-0 flex-1 items-center overflow-hidden text-ui-lg font-semibold leading-tight">
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  onClick={() => setRenameOpen(true)}
                  title="Click to rename conversation"
                  className="h-auto min-h-0 touch-or-compact:min-h-0 min-w-0 max-w-full shrink overflow-hidden justify-start p-0 text-left text-ui-lg font-semibold leading-tight text-foreground hover:bg-transparent group-hover/title:underline"
                >
                  <span className="truncate">{title}</span>
                </Button>
              </h1>
              <IconButton
                label="Rename conversation"
                size="icon-sm"
                onClick={() => setRenameOpen(true)}
                className="hidden @[400px]/thread:inline-flex size-5 min-h-0 touch-or-compact:min-h-0 min-w-0 touch-or-compact:min-w-0 shrink-0 text-muted-foreground opacity-0 transition-opacity group-hover/title:opacity-100 focus-visible:opacity-100 hover:text-foreground"
              >
                <PencilSimple size={12} aria-hidden="true" />
              </IconButton>
            </div>
          )}
          {session === undefined ? null : (
            <div className="flex min-w-0 max-w-full items-center gap-1 overflow-hidden text-ui-2xs text-muted-foreground">
              <span className="min-w-0 truncate font-medium text-foreground/80">{session.adapterId}</span>
              <span aria-hidden="true" className="shrink-0">
                ·
              </span>
              <Button
                type="button"
                variant="ghost"
                size="xs"
                onClick={copyPath}
                title={`Copy folder path: ${session.cwd}`}
                className="h-auto min-h-0 touch-or-compact:min-h-0 min-w-0 max-w-full flex-1 shrink overflow-hidden justify-start gap-1 p-0 font-mono text-ui-2xs font-normal text-muted-foreground hover:bg-transparent hover:text-foreground"
              >
                <FolderSimple size={11} className="shrink-0" aria-hidden="true" />
                <span className="min-w-0 truncate">{shortPath(session.cwd)}</span>
              </Button>
            </div>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-0.5 @[440px]/thread:gap-1">
          {showStateBadge ? (
            <>
              <StatusBadge
                tone={sessionTone(session.state)}
                pulse={activeTurn}
                className="hidden @[500px]/thread:inline-flex"
              >
                {sessionStateLabel(session.state)}
              </StatusBadge>
              <span
                title={sessionStateLabel(session.state)}
                className="inline-flex size-4 items-center justify-center @[500px]/thread:hidden"
              >
                <StatusDot tone={sessionTone(session.state)} pulse={activeTurn} />
              </span>
            </>
          ) : null}

          <span className={status.connected ? 'hidden @[380px]/thread:inline-flex' : 'inline-flex'}>
            <ConnectionIndicator status={status} />
          </span>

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
                      className="size-8 gap-1 px-0 text-muted-foreground touch-or-compact:min-h-8 touch-or-compact:min-w-8 @[460px]/thread:h-7 @[460px]/thread:w-auto @[460px]/thread:px-2 hover:text-foreground"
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
                <TooltipContent>Rename, fork, compact, export, or delete this chat</TooltipContent>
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
                <DropdownMenuItem onSelect={() => exp.load('json')}>
                  <span className="text-ui-sm">Export as JSON…</span>
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => exp.load('markdown')}>
                  <span className="text-ui-sm">Export as Markdown…</span>
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <MenuItem
                  label={archived ? 'Restore to active list' : 'Archive'}
                  hint={
                    archived ? 'Move back into your active chats' : 'Hide from active list without deleting'
                  }
                  reason={null}
                  onSelect={archive}
                />
                {onDelete === undefined ? null : (
                  <DropdownMenuItem variant="destructive" onSelect={() => onDelete(session)}>
                    <Trash size={14} className="shrink-0" aria-hidden="true" />
                    <span className="text-ui-sm">Delete permanently…</span>
                  </DropdownMenuItem>
                )}
              </DropdownMenuContent>
            </DropdownMenu>
          )}

          {onTogglePanel === undefined ? null : (
            <PanelLauncher
              hasSession={session !== undefined}
              activePanel={activePanel}
              waitingCount={waitingCount}
              compact={isCompact}
              onToggle={onTogglePanel}
            />
          )}

          <ThemeControl
            labelClassName="hidden @[580px]/thread:inline"
            triggerClassName="@[580px]/thread:h-7 @[580px]/thread:w-auto @[580px]/thread:px-2"
          />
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
