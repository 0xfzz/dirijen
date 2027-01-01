/**
 * The live inbox. Waiting times tick here so the shell does not re-render with
 * the clock.
 */
import { defineSurface, useToast } from '@dirijen/web-sdk/ui';
import { useCoordinationLineage } from '../../coordination/use-coordination-lineage.ts';
import { useNow } from '../../thread/use-now.ts';
import { type AttentionInbox, useAttentionInboxContext } from './inbox-context.tsx';
import { selectWaiting } from './inbox-model.ts';
import { describeInboxRows, type InboxRow } from './inbox-rows.ts';
import { AttentionInboxView, type AttentionInboxViewProps } from './inbox-view.tsx';

/** Coarse enough to be quiet, fine enough to drop an expired ask promptly. */
const TICK_MS = 5000;

interface LiveInboxProps {
  readonly inbox: AttentionInbox;
  readonly onNavigated?: (() => void) | undefined;
}

const AttentionInboxSurface = defineSurface('attention.inbox', AttentionInboxView);

function LiveInbox({ inbox, onNavigated }: LiveInboxProps) {
  const toast = useToast();
  const lineage = useCoordinationLineage();
  // The ticking clock can lag a newly raised ask; never judge one by a stale reading.
  const ticked = useNow(inbox.pending.length > 0, TICK_MS);
  const now = Math.max(ticked, ...inbox.pending.map((ask) => ask.createdAt));

  const toggleNotifications = (): void => {
    void inbox.notifications.toggle().then((status) => {
      if (status === 'on') toast.push('You will be notified while this tab is in the background.', 'info');
      else if (status === 'blocked')
        toast.push('The browser is blocking notifications for this site.', 'warning');
    });
  };

  const view: AttentionInboxViewProps = {
    rows: describeInboxRows(selectWaiting(inbox.pending, now), inbox.sessions, inbox.workspaces, lineage),
    now,
    onOpen: (row: InboxRow) => {
      inbox.open(row.ask);
      onNavigated?.();
    },
    onJumpNext: () => {
      inbox.jumpNext();
      onNavigated?.();
    },
    notifications: inbox.notifications.status,
    onToggleNotifications: toggleNotifications,
  };

  return <AttentionInboxSurface {...view} />;
}

export function AttentionInboxSection({ onNavigated }: { readonly onNavigated?: (() => void) | undefined }) {
  const inbox = useAttentionInboxContext();
  return inbox === null ? null : <LiveInbox inbox={inbox} onNavigated={onNavigated} />;
}
