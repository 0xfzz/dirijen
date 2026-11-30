import {
  Archive,
  Broom,
  DotsThree,
  DownloadSimple,
  GitBranch,
  PencilSimple,
  SidebarSimple,
  SlidersHorizontal,
  Terminal,
  Trash,
  Tray,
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
import { useApp, useSessionSync } from '../hooks/app-context.tsx';
import type { EventHubStatus } from '../hooks/event-hub.ts';
import { copyToClipboard, shortPath } from '../lib/format.ts';
import { ThemeControl } from '../theme/theme-control.tsx';
import { useAction } from './controls/action.ts';
import { useAdapterInfo } from './controls/adapter-info.ts';
import { availability, firstReason, idleAvailability } from './controls/capability.ts';
import { ExportDialog, useSessionExport } from './controls/export-control.tsx';
import { RefusalNotice } from './controls/refusal.tsx';
import { RenameDialog } from './controls/rename-dialog.tsx';
import { sessionStateLabel } from './session-title.ts';

interface ThreadHeaderProps {
  session: Session | undefined;
  title: string;
  status: EventHubStatus;
  waitingCount?: number;
  sessionsOpen?: boolean;
  detailOpen?: boolean;
  logsOpen?: boolean;
  onToggleSessions?: (() => void) | undefined;
  onToggleDetail?: (() => void) | undefined;
  onToggleLogs?: (() => void) | undefined;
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
  label,
  icon,
  reason,
  onSelect,
}: {
  label: string;
  icon: ReactNode;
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
      <div className="flex w-full min-w-0 flex-col gap-0.5">
        <span className="flex items-center gap-2 text-ui-sm">
          {icon}
          {label}
        </span>
        {reason === null ? null : (
          <span className="text-ui-2xs font-normal text-muted-foreground">{reason}</span>
        )}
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
  sessionsOpen = false,
  detailOpen = false,
  logsOpen = false,
  onToggleSessions,
  onToggleDetail,
  onToggleLogs,
  onDelete,
}: ThreadHeaderProps) {
  const { client } = useApp();
  const { upsertSession } = useSessionSync();
  const toast = useToast();
  const { adapter } = useAdapterInfo(client, session?.adapterId);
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
      <header className="flex h-12 shrink-0 items-center gap-1.5 border-b border-border bg-background px-3">
        {onToggleSessions === undefined ? null : (
          <IconButton
            label={sessionsOpen ? 'Hide conversations' : 'Show conversations'}
            size="icon-sm"
            onClick={onToggleSessions}
            className={cn(sessionsOpen ? 'text-foreground' : 'text-muted-foreground')}
          >
            <SidebarSimple size={17} aria-hidden="true" />
          </IconButton>
        )}

        <div className="min-w-0 flex-1 pl-0.5">
          {session === undefined ? (
            <div className="truncate text-ui-lg font-semibold leading-tight text-foreground">{title}</div>
          ) : (
            <button
              type="button"
              onClick={() => setRenameOpen(true)}
              title="Click to rename conversation"
              className="group/title flex max-w-full items-center gap-1 text-left"
            >
              <span className="truncate text-ui-lg font-semibold leading-tight text-foreground group-hover/title:underline">
                {title}
              </span>
              <PencilSimple
                size={12}
                aria-hidden="true"
                className="shrink-0 text-muted-foreground opacity-0 transition-opacity group-hover/title:opacity-100"
              />
            </button>
          )}
          {session === undefined ? null : (
            <div className="flex items-center gap-1.5 text-ui-2xs text-muted-foreground">
              <span className="shrink-0">{session.adapterId}</span>
              <span aria-hidden="true">·</span>
              <button
                type="button"
                onClick={copyPath}
                title={`Copy path: ${session.cwd}`}
                className="min-w-0 truncate font-mono hover:text-foreground"
              >
                {shortPath(session.cwd)}
              </button>
            </div>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {showStateBadge ? (
            <>
              <StatusBadge
                tone={sessionTone(session.state)}
                pulse={activeTurn}
                className="hidden compact:inline-flex"
              >
                {sessionStateLabel(session.state)}
              </StatusBadge>
              <span
                title={sessionStateLabel(session.state)}
                className="inline-flex size-5 items-center justify-center compact:hidden"
              >
                <StatusDot tone={sessionTone(session.state)} pulse={activeTurn} />
              </span>
            </>
          ) : null}

          <ConnectionIndicator status={status} />

          {session === undefined ? null : (
            <DropdownMenu>
              <Tooltip>
                <TooltipTrigger asChild>
                  <DropdownMenuTrigger asChild>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      aria-label="Conversation actions"
                      className="text-muted-foreground"
                    >
                      <DotsThree size={18} weight="bold" aria-hidden="true" />
                    </Button>
                  </DropdownMenuTrigger>
                </TooltipTrigger>
                <TooltipContent>Conversation actions</TooltipContent>
              </Tooltip>
              <DropdownMenuContent align="end" className="w-64">
                <DropdownMenuItem onSelect={() => setRenameOpen(true)}>
                  <span className="flex items-center gap-2 text-ui-sm">
                    <PencilSimple size={14} aria-hidden="true" />
                    Rename…
                  </span>
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <MenuItem
                  label="Fork"
                  icon={<GitBranch size={14} aria-hidden="true" />}
                  reason={forkReason}
                  onSelect={fork}
                />
                <MenuItem
                  label="Compact"
                  icon={<Broom size={14} aria-hidden="true" />}
                  reason={compactReason}
                  onSelect={compact}
                />
                <DropdownMenuSeparator />
                <DropdownMenuItem onSelect={() => exp.load('json')}>
                  <span className="flex items-center gap-2 text-ui-sm">
                    <DownloadSimple size={14} aria-hidden="true" />
                    Export JSON
                  </span>
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => exp.load('markdown')}>
                  <span className="flex items-center gap-2 text-ui-sm">
                    <DownloadSimple size={14} aria-hidden="true" />
                    Export Markdown
                  </span>
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <MenuItem
                  label={archived ? 'Restore' : 'Archive'}
                  icon={
                    archived ? (
                      <Tray size={14} aria-hidden="true" />
                    ) : (
                      <Archive size={14} aria-hidden="true" />
                    )
                  }
                  reason={null}
                  onSelect={archive}
                />
                {onDelete === undefined ? null : (
                  <DropdownMenuItem variant="destructive" onSelect={() => onDelete(session)}>
                    <span className="flex items-center gap-2 text-ui-sm">
                      <Trash size={14} aria-hidden="true" />
                      Delete…
                    </span>
                  </DropdownMenuItem>
                )}
              </DropdownMenuContent>
            </DropdownMenu>
          )}

          {onToggleDetail === undefined ? null : (
            <IconButton
              label={detailOpen ? 'Hide inspector' : 'Show inspector'}
              size="icon-sm"
              onClick={onToggleDetail}
              className={cn(
                'relative',
                detailOpen ? 'bg-accent text-accent-foreground' : 'text-muted-foreground',
              )}
            >
              <SlidersHorizontal size={16} aria-hidden="true" />
              {waitingCount > 0 ? (
                <span
                  aria-hidden="true"
                  className="absolute top-1 right-1 size-1.5 rounded-full bg-status-warning"
                />
              ) : null}
            </IconButton>
          )}

          {onToggleLogs === undefined ? null : (
            <IconButton
              label="Web logs"
              size="icon-sm"
              onClick={onToggleLogs}
              className={logsOpen ? 'bg-accent text-accent-foreground' : 'text-muted-foreground'}
            >
              <Terminal size={16} aria-hidden="true" />
            </IconButton>
          )}

          <ThemeControl />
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
