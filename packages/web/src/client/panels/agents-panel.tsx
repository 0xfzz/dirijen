/**
 * Agents inspector: run-scoped mission control with Run | Inbox | State | Activity
 * tabs. Every launcher inserts a composer mention; spawn/attach execution is
 * owned by the coordinator's dirijen-agent skill/CLI.
 */

import type { PromptReference, Session } from '@dirijen/web-sdk';
import {
  Alert,
  AlertDescription,
  Badge,
  Button,
  Dialog,
  DialogBody,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  IconButton,
  Input,
  Label,
  Overridable,
  ScopeProvider,
  SegmentedControl,
  Slot,
  StatusDot,
  Tabs,
  TabsList,
  TabsTrigger,
} from '@dirijen/web-sdk/ui';
import { ArrowsClockwise, DotsThree, Plus, Robot, UserSwitch, WarningCircle } from '@phosphor-icons/react';
import { useEffect, useMemo, useState } from 'react';
import { DelegateSessionDialog } from '../composer/delegate-session-dialog.tsx';
import { SpawnAgentDialog } from '../composer/spawn-agent-dialog.tsx';
import { ActivityView } from '../coordination/activity-view.tsx';
import { coordinationErrorCopy } from '../coordination/coordination-target-errors.ts';
import { InboxView } from '../coordination/inbox-view.tsx';
import { RunView } from '../coordination/run-view.tsx';
import { StateView } from '../coordination/state-view.tsx';
import { useCoordinationRun } from '../coordination/use-coordination-run.ts';
import { useOptionalApp } from '../hooks/app-context.tsx';
import { useEventStatus } from '../hooks/event-hub.ts';
import { requestComposerMention } from '../lib/composer-mention.ts';
import { useShellActions } from '../lib/shell-actions.ts';
import {
  agentsFocusParticipantSignal,
  agentsPanelTabSignal,
  agentsRunHintSignal,
} from '../lib/shell-signals.ts';
import { InspectorNoSessionState } from './inspector-empty-state.tsx';

type AgentsTab = 'run' | 'inbox' | 'state' | 'activity';

const AGENTS_TAB_CLASS =
  'h-9 min-h-9 shrink-0 gap-1 rounded-none border-b-2 border-transparent bg-transparent px-2 py-1 text-ui-xs font-medium shadow-none hover:bg-muted/30 data-[state=active]:border-brand data-[state=active]:bg-transparent data-[state=active]:text-foreground data-[state=active]:shadow-none dark:data-[state=active]:bg-transparent dark:data-[state=active]:ring-0 touch-or-compact:h-11 touch-or-compact:min-h-11';

export function AgentsPanel({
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
  const status = useEventStatus(app.events);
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

  useEffect(() => {
    void session?.id;
    setCancelAllOpen(false);
    setCancelAllError(null);
    setCloseRunOpen(false);
    setCloseRunError(null);
    setRunHint(null);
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
        icon={<Robot size={28} aria-hidden="true" />}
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

  const showRefreshBanner =
    run.error !== null && (tab !== 'run' || (run.hasLoaded && run.participants.length > 0));

  return (
    <ScopeProvider value={{ sessionId: session.id, ...(run.rootId !== null ? { runId: run.rootId } : {}) }}>
      <div data-ui="agents-panel" className="flex h-full min-h-0 flex-col">
        <header className="sticky top-0 z-20 shrink-0 border-b border-sidebar-border bg-sidebar">
          <div className="flex h-9 items-center gap-1.5 px-2.5 touch-or-compact:h-11">
            <Tabs
              value={tab}
              onValueChange={(value) => setTab(value as AgentsTab)}
              className="flex h-full min-w-0 flex-1 gap-0"
            >
              <TabsList
                variant="line"
                aria-label="Agents views"
                data-ui="agents-view-tabs"
                className="h-full w-full min-w-0 flex-1 flex-nowrap justify-start gap-0 overflow-x-auto border-b-0"
              >
                <TabsTrigger
                  value="run"
                  aria-label={run.participants.length > 0 ? `Run (${run.participants.length})` : 'Run'}
                  className={AGENTS_TAB_CLASS}
                >
                  <span>Run</span>
                  {run.participants.length > 0 ? (
                    <span className="text-ui-2xs font-normal tabular-nums text-muted-foreground">
                      {run.participants.length}
                    </span>
                  ) : null}
                </TabsTrigger>
                <TabsTrigger
                  value="inbox"
                  aria-label={counts.needsYou > 0 ? `Inbox (${counts.needsYou})` : 'Inbox'}
                  className={AGENTS_TAB_CLASS}
                >
                  <span>Inbox</span>
                  {counts.needsYou > 0 ? (
                    <span className="inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-warning px-1 text-ui-2xs font-semibold tabular-nums text-warning-foreground">
                      {counts.needsYou}
                    </span>
                  ) : null}
                </TabsTrigger>
                <TabsTrigger
                  value="state"
                  aria-label={run.stateEntries.length > 0 ? `State (${run.stateEntries.length})` : 'State'}
                  className={AGENTS_TAB_CLASS}
                >
                  <span>State</span>
                  {run.stateEntries.length > 0 ? (
                    <span className="text-ui-2xs font-normal tabular-nums text-muted-foreground">
                      {run.stateEntries.length}
                    </span>
                  ) : null}
                </TabsTrigger>
                <TabsTrigger value="activity" className={AGENTS_TAB_CLASS}>
                  <span>Activity</span>
                </TabsTrigger>
              </TabsList>
            </Tabs>
            <div className="flex shrink-0 items-center gap-0.5">
              {!status.connected ? (
                <span
                  data-ui="coordination-connection-state"
                  title="Reconnecting live stream"
                  className="inline-flex h-7 items-center gap-1 rounded-full border border-warning-border bg-warning-soft px-1.5 text-ui-2xs text-warning"
                >
                  <StatusDot tone="warning" pulse />
                  <span className="hidden @[24rem]/inspector:inline">Reconnecting</span>
                </span>
              ) : null}
              {run.refreshing ? (
                <span
                  data-ui="coordination-refresh-indicator"
                  title="Refreshing coordination run"
                  className="inline-flex size-7 items-center justify-center text-muted-foreground"
                >
                  <ArrowsClockwise size={13} className="animate-spin" aria-hidden="true" />
                  <span className="sr-only">Refreshing coordination run</span>
                </span>
              ) : null}
              <Slot id="agents.run.header.actions" context={{ session, run }} />
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    type="button"
                    size="icon-sm"
                    variant="ghost"
                    data-ui="agents-add-menu"
                    aria-label="Mention agent or session"
                    title="Mention agent or session"
                    className="size-7 text-muted-foreground hover:text-foreground"
                  >
                    <Plus size={14} aria-hidden="true" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-56">
                  <DropdownMenuItem data-ui="agents-mention-profile" onSelect={() => setSpawnAgentOpen(true)}>
                    <Robot size={13} className="shrink-0 text-muted-foreground" aria-hidden="true" />
                    <span>Spawn agent…</span>
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    data-ui="agents-mention-session"
                    onSelect={() => setDelegateSessionOpen(true)}
                  >
                    <UserSwitch size={13} className="shrink-0 text-muted-foreground" aria-hidden="true" />
                    <span>Delegate to session…</span>
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <IconButton type="button" size="icon-sm" variant="ghost" label="Agents panel actions">
                    <DotsThree size={15} aria-hidden="true" />
                  </IconButton>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-56">
                  <DropdownMenuItem
                    disabled={childSessionIds.length === 0 || shellActions === undefined}
                    onSelect={() => shellActions?.openSessionsInSplit(childSessionIds)}
                  >
                    <span>Open all panes</span>
                  </DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => openSettings('coordination-catalog')}>
                    <span>Open Agent Catalog settings</span>
                  </DropdownMenuItem>
                  {run.rootId !== null ? (
                    <DropdownMenuItem onSelect={() => void navigator.clipboard?.writeText(run.rootId ?? '')}>
                      <span>Copy run id</span>
                    </DropdownMenuItem>
                  ) : null}
                  <DropdownMenuSeparator />
                  <DropdownMenuItem disabled={run.refreshing} onSelect={() => void run.refresh()}>
                    <ArrowsClockwise
                      size={13}
                      className={
                        run.refreshing
                          ? 'shrink-0 animate-spin text-muted-foreground'
                          : 'shrink-0 text-muted-foreground'
                      }
                      aria-hidden="true"
                    />
                    <span>{run.refreshing ? 'Refreshing…' : 'Refresh'}</span>
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    disabled={activeDescendants.length === 0}
                    onSelect={() => {
                      setCancelAllError(null);
                      setCancelAllOpen(true);
                    }}
                  >
                    <span>Cancel all…</span>
                  </DropdownMenuItem>
                  {run.rootId !== null && (run.run === null || run.run.state === 'active') ? (
                    <DropdownMenuItem
                      onSelect={() => {
                        setCloseRunError(null);
                        setCloseRunState('cancelled');
                        setCloseRunOpen(true);
                      }}
                    >
                      <span>Close run…</span>
                    </DropdownMenuItem>
                  ) : null}
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          </div>
          {showRefreshBanner ? (
            <Alert
              data-ui="coordination-refresh-error"
              variant="destructive"
              className="mx-2.5 mb-1.5 px-2.5 py-1.5 text-ui-xs"
            >
              <WarningCircle size={13} aria-hidden="true" />
              <AlertDescription className="flex items-center gap-2 text-ui-xs">
                <span className="min-w-0 flex-1 break-words">{run.error}</span>
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  disabled={run.refreshing}
                  onClick={() => void run.refresh()}
                >
                  Retry
                </Button>
              </AlertDescription>
            </Alert>
          ) : null}
        </header>

        <div className="flex min-h-0 flex-1 flex-col">
          {runHint !== null ? (
            <Alert variant="default" className="mx-3 mt-2 px-2.5 py-2 text-ui-xs">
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
          ) : null}
          {tab === 'run' ? (
            <Overridable
              id="inspector.agents.run"
              props={{ session, run }}
              fallback={() => (
                <RunView
                  run={run}
                  sessionId={session.id}
                  sessionTitle={session.title}
                  onOpenSession={openSession}
                  onOpenSplit={openSplit}
                  onOpenDiffParticipant={(participant) => {
                    if (participant.sessionId !== null) {
                      openSession(participant.sessionId);
                      shellActions?.openInspectorPanel('git');
                    }
                  }}
                  onOpenInbox={() => setTab('inbox')}
                />
              )}
            />
          ) : null}
          {tab === 'inbox' ? (
            <Overridable
              id="inspector.agents.inbox"
              props={{ messages: run.messages, participants: run.participants }}
              fallback={() => (
                <InboxView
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
              )}
            />
          ) : null}
          {tab === 'state' ? (
            <Overridable
              id="inspector.agents.state"
              props={{ rootId: run.rootId, entries: run.stateEntries, participants: run.participants }}
              fallback={() => (
                <StateView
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
              )}
            />
          ) : null}
          {tab === 'activity' ? (
            <Overridable
              id="inspector.agents.activity"
              props={{ events: run.events, participants: run.participants, truncated: run.truncated }}
              fallback={() => (
                <ActivityView
                  events={run.events}
                  participants={run.participants}
                  messages={run.messages}
                  truncated={run.truncated}
                  onSelectParticipant={(participantId) => {
                    setTab('run');
                    agentsFocusParticipantSignal.emit(participantId);
                  }}
                  onOpenInbox={() => setTab('inbox')}
                  onOpenWorkspace={() => setTab('run')}
                  onLoadOlder={run.loadOlder}
                />
              )}
            />
          ) : null}
        </div>

        <Dialog
          open={cancelAllOpen}
          onOpenChange={(open) => {
            if (!open && !cancellingAll) setCancelAllOpen(false);
          }}
        >
          {cancelAllOpen ? (
            <>
              <DialogHeader>
                <DialogTitle>{`Cancel ${activeDescendants.length} active agent${activeDescendants.length === 1 ? '' : 's'}?`}</DialogTitle>
                <DialogDescription>
                  Cancels every active descendant in this run, including their pending questions.
                </DialogDescription>
              </DialogHeader>
              <DialogBody className="space-y-3">
                <div className="max-h-40 overflow-y-auto rounded-lg border border-border/70 p-2">
                  <ul className="m-0 list-none space-y-1 text-ui-xs">
                    {activeDescendants.map((participant) => (
                      <li key={participant.id} className="flex items-center justify-between gap-2">
                        <span className="truncate">{participant.name?.trim() || participant.role}</span>
                        <Badge variant="outline" size="sm">
                          {participant.state}
                        </Badge>
                      </li>
                    ))}
                  </ul>
                </div>
                <div className="space-y-1">
                  <Label htmlFor="cancel-all-reason" className="text-ui-2xs text-muted-foreground">
                    Reason (optional)
                  </Label>
                  <Input
                    id="cancel-all-reason"
                    value={cancelAllReason}
                    onChange={(event) => setCancelAllReason(event.target.value)}
                    placeholder="Stopped by user"
                    className="h-8 text-ui-xs"
                  />
                </div>
                {cancelAllError !== null ? (
                  <Alert variant="destructive">
                    <AlertDescription>{cancelAllError}</AlertDescription>
                  </Alert>
                ) : null}
              </DialogBody>
              <DialogFooter>
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  disabled={cancellingAll}
                  onClick={() => setCancelAllOpen(false)}
                >
                  Keep running
                </Button>
                <Button
                  type="button"
                  size="xs"
                  variant="destructive"
                  disabled={cancellingAll}
                  onClick={() => void cancelAll()}
                >
                  {cancellingAll ? 'Cancelling…' : 'Cancel all'}
                </Button>
              </DialogFooter>
            </>
          ) : null}
        </Dialog>

        <Dialog
          open={closeRunOpen}
          onOpenChange={(open) => {
            if (!open && !closingRun) setCloseRunOpen(false);
          }}
        >
          {closeRunOpen ? (
            <>
              <DialogHeader>
                <DialogTitle>Close coordination run?</DialogTitle>
                <DialogDescription>
                  Marks this run finished and cancels any remaining active child agents.
                </DialogDescription>
              </DialogHeader>
              <DialogBody className="space-y-3">
                <SegmentedControl<'cancelled' | 'completed'>
                  aria-label="Run close state"
                  value={closeRunState}
                  onValueChange={setCloseRunState}
                  options={[
                    { value: 'cancelled', label: 'Cancel run' },
                    { value: 'completed', label: 'Mark completed' },
                  ]}
                />
                <div className="space-y-1">
                  <Label htmlFor="close-run-reason" className="text-ui-2xs text-muted-foreground">
                    Reason (optional)
                  </Label>
                  <Input
                    id="close-run-reason"
                    value={closeRunReason}
                    onChange={(event) => setCloseRunReason(event.target.value)}
                    placeholder="Closed by operator"
                    className="h-8 text-ui-xs"
                  />
                </div>
                {closeRunError !== null ? (
                  <Alert variant="destructive">
                    <AlertDescription>{closeRunError}</AlertDescription>
                  </Alert>
                ) : null}
              </DialogBody>
              <DialogFooter>
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  disabled={closingRun}
                  onClick={() => setCloseRunOpen(false)}
                >
                  Keep active
                </Button>
                <Button
                  type="button"
                  size="xs"
                  variant={closeRunState === 'cancelled' ? 'destructive' : 'default'}
                  disabled={closingRun}
                  onClick={() => void confirmCloseRun()}
                >
                  {closingRun ? 'Closing…' : closeRunState === 'cancelled' ? 'Cancel run' : 'Complete run'}
                </Button>
              </DialogFooter>
            </>
          ) : null}
        </Dialog>

        <SpawnAgentDialog
          open={spawnAgentOpen}
          onOpenChange={setSpawnAgentOpen}
          client={app.client}
          cwd={session.cwd}
          onAddReference={addReferenceToComposer}
          onOpenCatalog={() => openSettings('coordination-catalog')}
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
