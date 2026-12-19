/**
 * Ambient coordination pill for `thread.header.coordination`: hidden for
 * ordinary chats, shows run participant/pending summary for runs.
 */

import type { Session } from '@dirijen/web-sdk';
import { Button, Overridable } from '@dirijen/web-sdk/ui';
import { UsersThree, WarningCircle } from '@phosphor-icons/react';
import { useShellActions } from '../lib/shell-actions.ts';
import { agentsPanelTabSignal } from '../lib/shell-signals.ts';
import { useCoordinationRun } from './use-coordination-run.ts';

export interface ThreadHeaderCoordinationPillViewProps {
  readonly session: Session | undefined;
  readonly count: number;
  readonly running: number;
  readonly blocked: number;
  readonly pending: number;
  readonly onOpenPanel: (tab: 'run' | 'inbox') => void;
}

export function ThreadHeaderCoordinationPillView({
  session,
  count,
  running,
  blocked,
  pending,
  onOpenPanel,
}: ThreadHeaderCoordinationPillViewProps) {
  if (session === undefined || count === 0) return null;
  const tooltip = `${count} agent${count === 1 ? '' : 's'}${running > 0 ? ` · ${running} running` : ''}${blocked > 0 ? ` · ${blocked} need attention` : ''}${pending > 0 ? ` · ${pending} waiting for an answer` : ''}`;

  return (
    <Overridable
      id="thread.header.coordination"
      props={{ session, count, running, blocked, pending, onOpenPanel }}
      fallback={() => (
        <div data-ui="thread-coordination-pill" className="inline-flex shrink-0 items-center gap-1">
          <Button
            type="button"
            size="xs"
            variant="outline"
            title={tooltip}
            aria-label={tooltip}
            onClick={() => onOpenPanel('run')}
            className="h-7 gap-1.5 rounded-full px-2.5 text-ui-xs"
          >
            <UsersThree size={13} aria-hidden="true" />
            <span className="hidden @[420px]/thread:inline">Agents</span>
            <span className="font-mono tabular-nums">{count}</span>
            {running > 0 ? <span className="size-1.5 rounded-full bg-info" aria-hidden="true" /> : null}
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
              className="h-7 gap-1 rounded-full border-warning-border bg-warning-soft px-2 text-ui-xs text-warning hover:bg-warning-soft/85"
            >
              <WarningCircle size={12} aria-hidden="true" />
              <span className="font-mono tabular-nums">{pending > 0 ? pending : `${blocked} blocked`}</span>
            </Button>
          ) : null}
        </div>
      )}
    />
  );
}

export function ThreadHeaderCoordinationPill({ session }: { readonly session: Session | undefined }) {
  const run = useCoordinationRun(session?.id);
  const shellActions = useShellActions();
  if (session === undefined || run.rootId === null) return null;
  const selfId = run.selfParticipant?.id;
  const participants = run.participants.filter((participant) => participant.id !== selfId);
  if (participants.length === 0) return null;
  const running = participants.filter((participant) => participant.state === 'running').length;
  const blocked = participants.filter((participant) => participant.state === 'blocked').length;
  const pending = run.messages.filter(
    (message) =>
      (message.kind === 'question' || message.kind === 'escalation') &&
      (message.status === 'pending' || message.status === 'delivered'),
  ).length;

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
