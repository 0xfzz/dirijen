import type { Session } from '../../shared/api.ts';
import { SidebarSimple, Sidebar as SidebarIcon } from '@phosphor-icons/react';
import { Badge } from '@/components/ui/badge.tsx';
import { Button } from '@/components/ui/button.tsx';
import { Separator } from '@/components/ui/separator.tsx';
import { ThemeControl } from '../theme/theme-control.tsx';
import { sessionStateLabel } from './session-title.ts';
import type { EventHubStatus } from '../hooks/event-hub.ts';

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

/** Main column header: what conversation this is, and how it is doing. */
export function ThreadHeader({ session, title, status, onOpenSessions, onOpenDetail }: ThreadHeaderProps) {
  return (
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
  );
}
