import {
  Archive,
  Broom,
  DotsThree,
  GitBranch,
  PencilSimple,
  Sidebar as SidebarIcon,
  SidebarSimple,
  Tray,
} from '@phosphor-icons/react';
import { type ReactNode, useState } from 'react';
import { Badge } from '@/components/ui/badge.tsx';
import { Button } from '@/components/ui/button.tsx';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu.tsx';
import { Separator } from '@/components/ui/separator.tsx';
import type { Session } from '../../shared/api.ts';
import { useApp } from '../hooks/app-context.tsx';
import type { EventHubStatus } from '../hooks/event-hub.ts';
import { ThemeControl } from '../theme/theme-control.tsx';
import { useAction } from './controls/action.ts';
import { useAdapterInfo } from './controls/adapter-info.ts';
import { availability, firstReason, idleAvailability } from './controls/capability.ts';
import { NoteLine, RefusalNotice } from './controls/refusal.tsx';
import { RenameDialog } from './controls/rename-dialog.tsx';
import { sessionStateLabel } from './session-title.ts';

interface ThreadHeaderProps {
  session: Session | undefined;
  title: string;
  status: EventHubStatus;
  /** Compact only: open the sessions drawer. */
  onOpenSessions?: (() => void) | undefined;
  /** Compact only: open the detail drawer. */
  onOpenDetail?: (() => void) | undefined;
}

/** Connection state, as one honest dot plus a word — never a silent failure. */
function ConnectionBadge({ status }: { status: EventHubStatus }) {
  if (status.connected) {
    return (
      <Badge variant="success-subtle" title={`Live · seq ${status.lastSeq}`}>
        live
      </Badge>
    );
  }
  return (
    <Badge variant="warning-subtle" title={status.error ?? 'Reconnecting'}>
      reconnecting
    </Badge>
  );
}

/**
 * A menu entry that can be DISABLED with its reason shown inside the menu.
 *
 * The menu stays a menu: an item the harness cannot honour is greyed and carries
 * the same sentence the detail panel would show, so a user opening the menu
 * learns why rather than finding the action missing.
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
 * Main column header: what conversation this is, how it is doing, and the quick
 * actions that belong next to its name.
 *
 * The menu performs the one-call actions (fork, compact, archive) and opens the
 * rename dialog; anything the adapter does not declare is disabled with the
 * reason visible in the menu itself. A refusal is core's own `code` + `hint`,
 * shown in a strip under the header.
 */
export function ThreadHeader({ session, title, status, onOpenSessions, onOpenDetail }: ThreadHeaderProps) {
  const { client } = useApp();
  const { adapter } = useAdapterInfo(client, session?.adapterId);
  const action = useAction();
  const [renameOpen, setRenameOpen] = useState(false);
  const [renameNote, setRenameNote] = useState<string | null>(null);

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
      return `Forked into ${created.id} — it appears in the conversation list.`;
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
      await client.archive(session.id, { archived: !archived });
      return archived ? 'Restored to the live list.' : 'Archived — its history is kept.';
    });
  };

  return (
    <>
      <header className="flex h-14 shrink-0 items-center gap-2 border-b border-border bg-background px-3">
        {onOpenSessions === undefined ? null : (
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label="Open conversations"
            onClick={onOpenSessions}
          >
            <SidebarSimple size={17} aria-hidden="true" />
          </Button>
        )}
        <div className="min-w-0 flex-1">
          <div className="truncate text-ui-xl font-semibold text-foreground">{title}</div>
          {session === undefined ? null : (
            <div className="flex items-center gap-1.5 text-ui-2xs text-muted-foreground">
              <span className="truncate">{session.adapterId}</span>
              <span aria-hidden="true">·</span>
              <span className="truncate font-mono">{session.cwd}</span>
            </div>
          )}
        </div>
        {session === undefined ? null : (
          <Badge variant={session.state === 'blocked' ? 'warning-subtle' : 'secondary'}>
            {sessionStateLabel(session.state)}
          </Badge>
        )}
        <ConnectionBadge status={status} />
        {session === undefined ? null : (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button type="button" variant="ghost" size="icon" aria-label="Conversation actions">
                <DotsThree size={18} aria-hidden="true" />
              </Button>
            </DropdownMenuTrigger>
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
              <MenuItem
                label={archived ? 'Restore' : 'Archive'}
                icon={
                  archived ? <Tray size={14} aria-hidden="true" /> : <Archive size={14} aria-hidden="true" />
                }
                reason={null}
                onSelect={archive}
              />
            </DropdownMenuContent>
          </DropdownMenu>
        )}
        {onOpenDetail === undefined ? null : (
          <>
            <Separator orientation="vertical" className="h-6" />
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label="Open session details"
              onClick={onOpenDetail}
            >
              <SidebarIcon size={17} aria-hidden="true" />
            </Button>
          </>
        )}
        <Separator orientation="vertical" className="hidden h-6 touch-or-compact:block" />
        <ThemeControl />
      </header>

      {session === undefined ? null : (
        <>
          {action.refusal === null ? null : (
            <div className="shrink-0 border-b border-border px-3 py-2">
              <RefusalNotice refusal={action.refusal} />
            </div>
          )}
          {action.note === null ? null : (
            <div className="shrink-0 border-b border-border px-3 py-1.5">
              <NoteLine note={action.note} />
            </div>
          )}
          {renameNote === null ? null : (
            <div className="shrink-0 border-b border-border px-3 py-1.5">
              <NoteLine note={renameNote} />
            </div>
          )}
          <RenameDialog
            client={client}
            session={session}
            open={renameOpen}
            onOpenChange={setRenameOpen}
            onRenamed={(next) => setRenameNote(`Renamed to “${next}”.`)}
          />
        </>
      )}
    </>
  );
}
