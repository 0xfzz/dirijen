/**
 * Ambient coordination pill for `thread.header.coordination`: hidden for
 * ordinary chats, shows run participant/pending summary for runs.
 */

import type { Session } from '@dirijen/web-sdk';
import { Button, defineSurface, StatusDot } from '@dirijen/web-sdk/ui';
import { UsersThree, WarningCircle } from '@phosphor-icons/react';
import { useShellActions } from '../lib/shell-actions.ts';
import { agentsPanelTabSignal } from '../lib/shell-signals.ts';
import { pendingMessages, selectRoster } from './selectors.ts';
import { useCoordinationRun } from './use-coordination-run.ts';

export interface ThreadHeaderCoordinationPillViewProps {
  readonly session: Session | undefined;
  readonly count: number;
  readonly running: number;
  readonly blocked: number;
  readonly pending: number;
  readonly onOpenPanel: (tab: 'run' | 'inbox') => void;
}

export function ThreadHeaderCoordinationPillView(props: ThreadHeaderCoordinationPillViewProps) {
  if (props.session === undefined || props.count === 0) return null;
  return <CoordinationPillSurface {...props} />;
}

const CoordinationPillSurface = defineSurface('thread.header.coordination', CoordinationPill);

function CoordinationPill({
  count,
  running,
  blocked,
  pending,
  onOpenPanel,
}: ThreadHeaderCoordinationPillViewProps) {
  const tooltip = `${count} agent${count === 1 ? '' : 's'}${running > 0 ? ` · ${running} running` : ''}${blocked > 0 ? ` · ${blocked} need attention` : ''}${pending > 0 ? ` · ${pending} waiting for an answer` : ''}`;

  return (
    <div data-ui="thread-coordination-pill" className="inline-flex shrink-0 items-center gap-1">
      <Button
        type="button"
        size="xs"
        variant="outline"
        title={tooltip}
        aria-label={tooltip}
        onClick={() => onOpenPanel('run')}
        className="h-7 gap-1.5 rounded-full px-2.5 text-ui-xs touch-or-compact:h-11 touch-or-compact:min-w-11"
      >
        <UsersThree size={13} aria-hidden="true" />
        <span className="hidden @[420px]/thread:inline">Agents</span>
        <span className="tabular-nums">{count}</span>
        {running > 0 ? <StatusDot tone="info" size="xs" /> : null}
      </Button>
      {pending > 0 || blocked > 0 ? (
        <Button
          type="button"
          size="xs"
          variant="outline"
          title={pending > 0 ? `${pending} waiting for an answer` : `${blocked} blocked`}
          aria-label={
            pending > 0 ? `${pending} questions waiting in Inbox` : `${blocked} blocked participants`
          }
          onClick={(event) => {
            event.stopPropagation();
            onOpenPanel(pending > 0 ? 'inbox' : 'run');
          }}
          className="h-7 gap-1 rounded-full border-warning-border bg-warning-soft px-2 text-ui-xs text-warning hover:bg-warning-soft/85 touch-or-compact:h-11"
        >
          <WarningCircle size={12} aria-hidden="true" />
          <span className="tabular-nums">{pending > 0 ? pending : `${blocked} blocked`}</span>
        </Button>
      ) : null}
    </div>
  );
}

export function ThreadHeaderCoordinationPill({ session }: { readonly session: Session | undefined }) {
  const run = useCoordinationRun(session?.id);
  const shellActions = useShellActions();
  if (session === undefined || run.rootId === null) return null;
  // Same population as the Agents roster and the composer chip: this session is not one of "its agents".
  const participants = selectRoster(run.participants, run.selfParticipant?.id);
  if (participants.length === 0) return null;
  const running = participants.filter((participant) => participant.state === 'running').length;
  const blocked = participants.filter((participant) => participant.state === 'blocked').length;
  const pending = pendingMessages(run.messages).length;

  const openPanel = (tab: 'run' | 'inbox'): void => {
    agentsPanelTabSignal.emit(tab);
    if (shellActions !== undefined) shellActions.openInspectorPanel('agents');
  };

  return (
    <ThreadHeaderCoordinationPillView
      session={session}
      count={participants.length}
      running={running}
      blocked={blocked}
      pending={pending}
      onOpenPanel={openPanel}
    />
  );
}
