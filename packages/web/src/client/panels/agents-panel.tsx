/**
 * Agents inspector: run-scoped mission control with Run | Inbox | State | Activity
 * tabs. Every launcher inserts a composer mention; spawn/attach execution is
 * owned by the coordinator's dirijen-agent skill/CLI.
 */

import type { PromptReference, Session } from '@dirijen/web-sdk';
import { Alert, AlertDescription, Button, defineSurface, ScopeProvider } from '@dirijen/web-sdk/ui';
import { UsersThree } from '@phosphor-icons/react';
import { useEffect, useMemo, useState } from 'react';
import { DelegateSessionDialog } from '../composer/delegate-session-dialog.tsx';
import { SpawnAgentDialog } from '../composer/spawn-agent-dialog.tsx';
import { useCoordinationRun } from '../coordination/use-coordination-run.ts';
import { useOptionalApp } from '../hooks/app-context.tsx';
import { requestComposerMention } from '../lib/composer-mention.ts';
import { coordinationErrorCopy } from '../lib/coordination-target-errors.ts';
import { SETTINGS_SECTION_IDS } from '../lib/settings-sections.ts';
import { useShellActions } from '../lib/shell-actions.ts';
import {
  agentsFocusParticipantSignal,
  agentsPanelTabSignal,
  agentsRunHintSignal,
} from '../lib/shell-signals.ts';
import { AgentsPanelFooter, AgentsPanelMenu } from './agents-panel-actions.tsx';
import { AgentsCancelAllDialog, AgentsCloseRunDialog } from './agents-panel-dialogs.tsx';
import { AgentsPanelHeader, type AgentsTab } from './agents-panel-header.tsx';
import {
  AgentsActivitySurface,
  AgentsInboxSurface,
  AgentsRunSurface,
  AgentsStateSurface,
} from './agents-panel-views.tsx';
import { InspectorNoSessionState } from './inspector-empty-state.tsx';

export const AgentsPanel = defineSurface('inspector.agents', AgentsPanelView);

function AgentsPanelView({
  session,
  onSelectSession,
}: {
  readonly session: Session | undefined;
  readonly onSelectSession?: ((sessionId: string) => void) | undefined;
}) {
  const app = useOptionalApp();
  if (app === null) {
    return (
      <div className="flex h-full items-center justify-center p-4 text-ui-xs text-muted-foreground">
        Coordination inspector requires the app context.
      </div>
    );
  }
  return <AgentsPanelConnected app={app} session={session} onSelectSession={onSelectSession} />;
}

function AgentsPanelConnected({
  app,
  session,
  onSelectSession,
}: {
  readonly app: NonNullable<ReturnType<typeof useOptionalApp>>;
  readonly session: Session | undefined;
  readonly onSelectSession?: ((sessionId: string) => void) | undefined;
}) {
  const run = useCoordinationRun(session?.id);
  const shellActions = useShellActions();
  const [tab, setTab] = useState<AgentsTab>('run');
  const [cancelAllOpen, setCancelAllOpen] = useState(false);
  const [cancelAllReason, setCancelAllReason] = useState('');
  const [cancellingAll, setCancellingAll] = useState(false);
  const [cancelAllError, setCancelAllError] = useState<string | null>(null);
  const [closeRunOpen, setCloseRunOpen] = useState(false);
  const [closeRunState, setCloseRunState] = useState<'completed' | 'cancelled'>('cancelled');
  const [closeRunReason, setCloseRunReason] = useState('');
  const [closingRun, setClosingRun] = useState(false);
  const [closeRunError, setCloseRunError] = useState<string | null>(null);
  const [runHint, setRunHint] = useState<string | null>(null);
  const [spawnAgentOpen, setSpawnAgentOpen] = useState(false);
  const [delegateSessionOpen, setDelegateSessionOpen] = useState(false);
  const [timelineOpen, setTimelineOpen] = useState(true);
  const [rosterFilter, setRosterFilter] = useState('');
  const [filterEditing, setFilterEditing] = useState(false);

  useEffect(() => {
    void session?.id;
    setCancelAllOpen(false);
    setCancelAllError(null);
    setCloseRunOpen(false);
    setCloseRunError(null);
    setRunHint(null);
    setRosterFilter('');
    setFilterEditing(false);
  }, [session?.id]);

  useEffect(() => {
    const unsubscribeTab = agentsPanelTabSignal.subscribe((nextTab) => {
      setTab(nextTab);
    });
    const unsubscribeHint = agentsRunHintSignal.subscribe((hint) => {
      setRunHint(hint);
    });
    return () => {
      unsubscribeTab();
      unsubscribeHint();
    };
  }, []);

  const rosterCount = useMemo(
    () => run.participants.filter((participant) => participant.id !== run.selfParticipant?.id).length,
    [run.participants, run.selfParticipant],
  );

  const counts = useMemo(() => {
    const selfId = run.selfParticipant?.id;
    const children = run.participants.filter((participant) => participant.id !== selfId);
    const running = children.filter((participant) => participant.state === 'running').length;
    const waiting = children.filter((participant) => participant.state === 'waiting').length;
    const queued = children.filter((participant) => participant.state === 'queued').length;
    const blocked = children.filter((participant) => participant.state === 'blocked').length;
    const pending = run.messages.filter(
      (message) =>
        (message.kind === 'question' || message.kind === 'escalation') &&
        (message.status === 'pending' || message.status === 'delivered'),
    ).length;
    return { running, waiting, queued, blocked, needsYou: pending };
  }, [run.messages, run.participants, run.selfParticipant]);

  const activeDescendants = useMemo(() => {
    const selfId = run.selfParticipant?.id;
    return run.participants.filter(
      (participant) =>
        participant.id !== selfId &&
        participant.state !== 'completed' &&
        participant.state !== 'failed' &&
        participant.state !== 'cancelled',
    );
  }, [run.participants, run.selfParticipant]);

  const childSessionIds = useMemo(
    () =>
      run.participants
        .filter(
          (participant) =>
            participant.sessionId !== null &&
            participant.sessionId !== session?.id &&
            participant.id !== run.selfParticipant?.id,
        )
        .map((participant) => participant.sessionId as string),
    [run.participants, run.selfParticipant, session?.id],
  );

  if (session === undefined) {
    return (
      <InspectorNoSessionState
        panelId="agents"
        icon={<UsersThree size={28} aria-hidden="true" />}
        hint="Select or start a conversation to see its coordination run."
      />
    );
  }

  const openSession = (sessionId: string): void => {
    if (shellActions !== undefined) shellActions.openSessions([sessionId]);
    else onSelectSession?.(sessionId);
  };

  const openSplit = (sessionId: string): void => {
    if (shellActions !== undefined) shellActions.openSessionsInSplit([sessionId]);
    else onSelectSession?.(sessionId);
  };

  const openSettings = (section: string): void => {
    shellActions?.openSettingsSection(section);
  };

  const addReferenceToComposer = (reference: PromptReference): void => {
    if (reference.kind === 'agent-profile' && reference.profileId !== undefined) {
      const payload = { profileId: reference.profileId, label: reference.name };
      if (shellActions !== undefined) shellActions.insertComposerMention('agent-profile', payload);
      else requestComposerMention('agent-profile', payload);
      return;
    }
    if (reference.kind === 'agent-session' && reference.sessionId !== undefined) {
      const payload = { sessionId: reference.sessionId, label: reference.name };
      if (shellActions !== undefined) shellActions.insertComposerMention('agent-session', payload);
      else requestComposerMention('agent-session', payload);
    }
  };

  const cancelAll = async (): Promise<void> => {
    setCancellingAll(true);
    setCancelAllError(null);
    try {
      const settled = await Promise.allSettled(
        activeDescendants.map((participant) =>
          run.cancelParticipant(participant.id, {
            ...(cancelAllReason.trim() !== '' ? { reason: cancelAllReason.trim() } : {}),
            cascade: true,
          }),
        ),
      );
      const failures: string[] = [];
      settled.forEach((result, index) => {
        if (result.status !== 'rejected') return;
        const participant = activeDescendants[index];
        const name = participant?.name?.trim() || participant?.role || participant?.id || 'agent';
        failures.push(`${name}: ${coordinationErrorCopy(result.reason).message}`);
      });
      await run.refresh();
      if (failures.length === 0) {
        setCancelAllOpen(false);
        setCancelAllReason('');
      } else {
        const cancelled = activeDescendants.length - failures.length;
        setCancelAllError(
          `Cancelled ${cancelled} of ${activeDescendants.length} agent${activeDescendants.length === 1 ? '' : 's'}. Failed: ${failures.join('; ')}`,
        );
      }
    } finally {
      setCancellingAll(false);
    }
  };

  const confirmCloseRun = async (): Promise<void> => {
    setClosingRun(true);
    setCloseRunError(null);
    try {
      await run.closeRun(closeRunState, {
        cancelActive: true,
        ...(closeRunReason.trim() !== '' ? { reason: closeRunReason.trim() } : {}),
      });
      setCloseRunOpen(false);
      setCloseRunReason('');
    } catch (caught) {
      setCloseRunError(coordinationErrorCopy(caught).message);
    } finally {
      setClosingRun(false);
    }
  };

  return (
    <ScopeProvider value={{ sessionId: session.id, ...(run.rootId !== null ? { runId: run.rootId } : {}) }}>
      <div data-ui="agents-panel" className="flex h-full min-h-0 flex-col">
        <AgentsPanelHeader
          session={session}
          run={run}
          tab={tab}
          onTabChange={setTab}
          needsYouCount={counts.needsYou}
          rosterCount={rosterCount}
          menu={
            tab === 'run' ? (
              <AgentsPanelMenu
                run={run}
                childSessionIds={childSessionIds}
                canOpenAllPanes={shellActions !== undefined}
                onOpenAllPanes={() => shellActions?.openSessionsInSplit(childSessionIds)}
                onOpenSettings={() => openSettings(SETTINGS_SECTION_IDS.coordinationCatalog)}
                onSpawnAgent={() => setSpawnAgentOpen(true)}
                onDelegateSession={() => setDelegateSessionOpen(true)}
                activeDescendantCount={activeDescendants.length}
                onRequestCancelAll={() => {
                  setCancelAllError(null);
                  setCancelAllOpen(true);
                }}
                onRequestCloseRun={() => {
                  setCloseRunError(null);
                  setCloseRunState('cancelled');
                  setCloseRunOpen(true);
                }}
                onOpenFilter={() => setFilterEditing(true)}
              />
            ) : null
          }
        />

        <div className="flex min-h-0 flex-1 flex-col">
          {runHint !== null ? (
            <div className="px-3 pt-2">
              <Alert variant="default" className="px-2.5 py-2 text-ui-xs">
                <AlertDescription className="flex flex-wrap items-center gap-2 text-ui-xs">
                  <span>{runHint}</span>
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    className="h-6 px-1.5"
                    onClick={() => setRunHint(null)}
                  >
                    Dismiss
                  </Button>
                </AlertDescription>
              </Alert>
            </div>
          ) : null}
          {tab === 'run' ? (
            <>
              <AgentsRunSurface
                session={session}
                run={run}
                onOpenSession={openSession}
                onOpenSplit={openSplit}
                onOpenDiffParticipant={(participant) => {
                  if (participant.sessionId !== null) {
                    openSession(participant.sessionId);
                    shellActions?.openInspectorPanel('git');
                  }
                }}
                onOpenInbox={() => setTab('inbox')}
                rosterFilter={rosterFilter}
                onRosterFilterChange={setRosterFilter}
                filterEditing={filterEditing}
                onFilterEditingChange={setFilterEditing}
              />
              <AgentsPanelFooter
                run={run}
                rosterFilterActive={rosterFilter.trim() !== ''}
                onClearRosterFilter={() => {
                  setRosterFilter('');
                  setFilterEditing(false);
                }}
              />
            </>
          ) : null}
          {tab === 'inbox' ? (
            <AgentsInboxSurface
              messages={run.messages}
              participants={run.participants}
              onReply={run.replyMessage}
              onSendChannel={run.sendChannelMessage}
              onOpenAgent={(participant) => {
                setTab('run');
                agentsFocusParticipantSignal.emit(participant.id);
              }}
              onOpenChat={openSession}
            />
          ) : null}
          {tab === 'state' ? (
            <AgentsStateSurface
              rootId={run.rootId}
              entries={run.stateEntries}
              participants={run.participants}
              onPut={run.putStateEntry}
              onDelete={run.deleteStateEntry}
              onRefresh={async () => {
                const store = run.store;
                await run.refresh();
                return store === null ? undefined : store.getState().stateEntries;
              }}
              onOpenAgent={(participant) => {
                setTab('run');
                agentsFocusParticipantSignal.emit(participant.id);
              }}
            />
          ) : null}
          {tab === 'activity' ? (
            <AgentsActivitySurface
              session={session}
              events={run.events}
              participants={run.participants}
              messages={run.messages}
              truncated={run.truncated}
              timelineOpen={timelineOpen}
              onTimelineOpenChange={setTimelineOpen}
              onSelectParticipant={(participantId) => {
                setTab('run');
                agentsFocusParticipantSignal.emit(participantId);
              }}
              onOpenInbox={() => setTab('inbox')}
              onOpenWorkspace={() => setTab('run')}
              onLoadOlder={run.loadOlder}
            />
          ) : null}
        </div>

        <AgentsCancelAllDialog
          open={cancelAllOpen}
          onOpenChange={setCancelAllOpen}
          activeDescendants={activeDescendants}
          reason={cancelAllReason}
          onReasonChange={setCancelAllReason}
          error={cancelAllError}
          cancelling={cancellingAll}
          onConfirm={cancelAll}
        />

        <AgentsCloseRunDialog
          open={closeRunOpen}
          onOpenChange={setCloseRunOpen}
          state={closeRunState}
          onStateChange={setCloseRunState}
          reason={closeRunReason}
          onReasonChange={setCloseRunReason}
          error={closeRunError}
          closing={closingRun}
          onConfirm={confirmCloseRun}
        />

        <SpawnAgentDialog
          open={spawnAgentOpen}
          onOpenChange={setSpawnAgentOpen}
          client={app.client}
          cwd={session.cwd}
          onAddReference={addReferenceToComposer}
          onOpenCatalog={() => openSettings(SETTINGS_SECTION_IDS.coordinationCatalog)}
        />
        <DelegateSessionDialog
          open={delegateSessionOpen}
          onOpenChange={setDelegateSessionOpen}
          client={app.client}
          activeSession={session}
          onAddReference={addReferenceToComposer}
        />
      </div>
    </ScopeProvider>
  );
}
