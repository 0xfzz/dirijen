/**
 * The "Needs you" inbox: every agent waiting on the person, longest first.
 * Presentational; `inbox-section.tsx` supplies live data.
 */
import {
  Badge,
  Button,
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
  defineSurface,
  IconButton,
  Slot,
} from '@dirijen/web-sdk/ui';
import { formatRelativeTime } from '@dirijen/web-sdk/ui/format';
import { ArrowBendDownRight, Bell, BellRinging, BellSlash, CaretRight } from '@phosphor-icons/react';
import { modKeyLabel } from '../../lib/platform.ts';
import { AttentionKindIcon, kindLabel } from '../card-shell.tsx';
import type { InboxRow } from './inbox-rows.ts';
import type { NotificationStatus } from './use-attention-notifications.ts';

const NOTIFICATION_LABEL: Record<NotificationStatus, string> = {
  on: 'Turn off notifications',
  off: 'Notify me when an agent needs me',
  blocked: 'The browser is blocking notifications for this site',
  unsupported: 'This browser cannot show notifications',
};

const NOTIFICATION_ICON: Record<NotificationStatus, typeof Bell> = {
  on: BellRinging,
  off: Bell,
  blocked: BellSlash,
  unsupported: BellSlash,
};

export type AttentionInboxViewProps = {
  readonly rows: readonly InboxRow[];
  readonly now: number;
  readonly onOpen: (row: InboxRow) => void;
  readonly onJumpNext: () => void;
  readonly notifications: NotificationStatus;
  readonly onToggleNotifications: () => void;
};

interface InboxItemProps {
  readonly row: InboxRow;
  readonly now: number;
  readonly onOpen: (row: InboxRow) => void;
}

function InboxItem({ row, now, onOpen }: InboxItemProps) {
  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      data-ui="attention-inbox-item"
      data-inbox-request={row.ask.id}
      onClick={() => onOpen(row)}
      className="h-auto min-h-10 w-full items-start justify-start gap-2 px-2 py-1.5 text-left font-normal"
    >
      <AttentionKindIcon kind={row.ask.kind} size={14} className="mt-0.5 shrink-0 text-muted-foreground" />
      <span className="min-w-0 flex-1">
        <span className="flex items-baseline gap-2">
          <span data-untrusted="text" className="min-w-0 flex-1 truncate text-ui-sm">
            {row.agent}
          </span>
          <span className="shrink-0 text-ui-xs text-muted-foreground">
            {formatRelativeTime(row.ask.createdAt, now)}
          </span>
        </span>
        <span data-untrusted="text" className="block truncate text-ui-xs text-muted-foreground">
          {kindLabel(row.ask.kind)}: {row.ask.title}
        </span>
        {row.origin === undefined ? null : (
          <span data-untrusted="text" className="block truncate text-ui-xs text-subtle-foreground">
            {row.origin}
          </span>
        )}
      </span>
    </Button>
  );
}

const InboxItemSurface = defineSurface('attention.inbox.item', InboxItem);

export function AttentionInboxView({
  rows,
  now,
  onOpen,
  onJumpNext,
  notifications,
  onToggleNotifications,
}: AttentionInboxViewProps) {
  if (rows.length === 0) return null;
  const NotificationIcon = NOTIFICATION_ICON[notifications];
  const unavailable = notifications === 'blocked' || notifications === 'unsupported';
  return (
    <section
      aria-label="Needs you"
      data-ui="attention-inbox"
      className="border-b border-sidebar-border px-2 py-1"
    >
      <Collapsible>
        <div className="flex min-h-8 items-center gap-1.5 px-1">
          <CollapsibleTrigger
            data-ui="attention-inbox-toggle"
            className="group/inbox flex min-h-8 min-w-0 flex-1 items-center gap-1.5 rounded-md text-left touch-or-compact:min-h-11"
          >
            <h2 className="text-ui-xs font-medium">Needs you</h2>
            <Badge variant="warning-subtle" data-ui="attention-inbox-count">
              {rows.length}
            </Badge>
            <CaretRight
              size={12}
              className="shrink-0 text-muted-foreground transition-transform duration-(--duration-fast) group-data-[state=open]/inbox:rotate-90"
              aria-hidden="true"
            />
          </CollapsibleTrigger>
          <Slot id="attention.inbox.header" />
          <IconButton
            label="Jump to next blocked agent"
            shortcut={`${modKeyLabel()}J`}
            size="icon-sm"
            data-ui="attention-inbox-next"
            onClick={onJumpNext}
            className="text-muted-foreground touch-or-compact:size-11 hover:text-foreground"
          >
            <ArrowBendDownRight size={14} aria-hidden="true" />
          </IconButton>
          <IconButton
            label={NOTIFICATION_LABEL[notifications]}
            {...(unavailable ? { disabledReason: NOTIFICATION_LABEL[notifications] } : {})}
            aria-pressed={notifications === 'on'}
            size="icon-sm"
            data-ui="attention-inbox-notify"
            onClick={onToggleNotifications}
            className="text-muted-foreground touch-or-compact:size-11 hover:text-foreground"
          >
            <NotificationIcon size={14} aria-hidden="true" />
          </IconButton>
        </div>
        <CollapsibleContent>
          <ul className="max-h-64 overflow-y-auto pb-1 touch-or-compact:max-h-none">
            {rows.map((row) => (
              <li key={`${row.ask.sessionId}:${row.ask.id}`}>
                <InboxItemSurface row={row} now={now} onOpen={onOpen} />
              </li>
            ))}
          </ul>
        </CollapsibleContent>
      </Collapsible>
    </section>
  );
}
