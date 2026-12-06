import type { Message, Session } from '@dirijen/web-sdk';
import { Alert, AlertDescription, Button, Overridable, Slot } from '@dirijen/web-sdk/ui';
import { WarningCircle } from '@phosphor-icons/react';
import { Composer } from '../composer/composer.tsx';
import { useApp } from '../hooks/app-context.tsx';
import type { EventHubStatus } from '../hooks/event-hub.ts';
import type { RightPanelId } from '../panels/panel-pins.ts';
import { sessionIsBusy } from '../sidebar/session-title.ts';
import { OnboardingState } from './onboarding-state.tsx';
import { ThreadHeader } from './thread-header.tsx';
import { TranscriptView } from './transcript-view.tsx';

interface ThreadPaneProps {
  session: Session | undefined;
  title: string;
  messages: readonly Message[];
  loading: boolean;
  error: string | null;
  status: EventHubStatus;
  waitingCount?: number;
  compact?: boolean;
  hasOlder?: boolean;
  loadingOlder?: boolean;
  onLoadOlder?: (() => void) | undefined;
  /** Sessions list facts, needed only by the zero-session onboarding state. */
  hasSessions: boolean;
  onboarding: {
    adapters: Parameters<typeof OnboardingState>[0]['adapters'];
    sessions: Parameters<typeof OnboardingState>[0]['sessions'];
    workspaces?: Parameters<typeof OnboardingState>[0]['workspaces'];
    serverCwd?: string;
    recentFolders?: readonly string[];
    refreshing: boolean;
    onRefresh: () => void;
    draft?: Parameters<typeof OnboardingState>[0]['draft'];
    onSelectSession?: Parameters<typeof OnboardingState>[0]['onSelectSession'];
    onWorkspaceCreated?: Parameters<typeof OnboardingState>[0]['onWorkspaceCreated'];
    onCreateWorktree?: Parameters<typeof OnboardingState>[0]['onCreateWorktree'];
    /** Select a session the onboarding form just created. */
    onSessionCreated: Parameters<typeof OnboardingState>[0]['onSessionCreated'];
  };
  sessionsOpen?: boolean;
  activePanel?: RightPanelId | null | undefined;
  onToggleSessions?: (() => void) | undefined;
  onTogglePanel?: ((panel: RightPanelId) => void) | undefined;
  onDeleteSession?: ((session: Session) => void) | undefined;
}

/**
 * The main column: header → thread → attention/status notice → composer.
 */
export function ThreadPane({
  session,
  title,
  messages,
  loading,
  error,
  status,
  waitingCount = 0,
  compact = false,
  hasOlder,
  loadingOlder,
  onLoadOlder,
  hasSessions,
  onboarding,
  sessionsOpen = false,
  activePanel = null,
  onToggleSessions,
  onTogglePanel,
  onDeleteSession,
}: ThreadPaneProps) {
  const { client } = useApp();

  if (session === undefined) {
    return (
      <main
        id="main-content"
        tabIndex={-1}
        aria-label="Workspace"
        className="@container/thread flex h-full min-h-0 flex-col bg-background outline-none"
      >
        <Overridable
          id="thread.header"
          props={{ session, title, compact }}
          fallback={() => (
            <ThreadHeader
              session={undefined}
              title={hasSessions ? 'Dirijen' : 'Welcome'}
              status={status}
              compact={compact}
              sessionsOpen={sessionsOpen}
              activePanel={activePanel}
              onToggleSessions={onToggleSessions}
              onTogglePanel={onTogglePanel}
            />
          )}
        />
        <Slot id="thread.empty" context={{ hasSessions }} />
        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain">
          <div className="my-auto w-full">
            <Overridable
              id="app.onboarding"
              fallback={() => (
                <OnboardingState
                  adapters={onboarding.adapters}
                  sessions={onboarding.sessions}
                  workspaces={onboarding.workspaces}
                  serverCwd={onboarding.serverCwd}
                  recentFolders={onboarding.recentFolders}
                  refreshing={onboarding.refreshing}
                  onRefresh={onboarding.onRefresh}
                  draft={onboarding.draft}
                  onSelectSession={onboarding.onSelectSession}
                  onWorkspaceCreated={onboarding.onWorkspaceCreated}
                  onCreateWorktree={onboarding.onCreateWorktree}
                  onSessionCreated={onboarding.onSessionCreated}
                />
              )}
            />
          </div>
        </div>
      </main>
    );
  }

  const busy = sessionIsBusy(session.state);

  const jumpToAttention = (): void => {
    const cards = document.querySelectorAll('[data-block="attention"]');
    const target = cards[cards.length - 1];
    if (target instanceof HTMLElement) {
      target.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  };

  return (
    <main
      id="main-content"
      tabIndex={-1}
      aria-label="Workspace"
      className="@container/thread flex h-full min-h-0 flex-col bg-background outline-none"
    >
      <Overridable
        id="thread.header"
        props={{ session, title, compact }}
        fallback={() => (
          <ThreadHeader
            session={session}
            title={title}
            status={status}
            waitingCount={waitingCount}
            compact={compact}
            sessionsOpen={sessionsOpen}
            activePanel={activePanel}
            onToggleSessions={onToggleSessions}
            onTogglePanel={onTogglePanel}
            onDelete={onDeleteSession}
          />
        )}
      />
      {error === null ? null : (
        <div className="shrink-0 border-b border-destructive/40 px-4 py-2 max-compact:px-3">
          <Alert variant="destructive" className="mx-auto max-w-[var(--chat-content-max-width)] py-2">
            <AlertDescription className="text-ui-sm">{error}</AlertDescription>
          </Alert>
        </div>
      )}
      <Slot id="transcript.above" context={{ session, busy, messages }} />
      <TranscriptView
        key={`transcript:${session.id}`}
        messages={messages}
        loading={loading}
        busy={busy}
        hasOlder={hasOlder}
        resolveAttachmentUrl={client.attachmentUrl}
        loadingOlder={loadingOlder}
        onLoadOlder={onLoadOlder}
      />
      <Slot id="transcript.below" context={{ session, busy, messages }} />

      {waitingCount > 0 ? (
        <div className="shrink-0 bg-background px-4 pb-1 max-compact:px-3">
          <Alert
            variant="warning"
            className="mx-auto w-full max-w-[var(--chat-content-max-width)] items-center justify-between gap-2 px-3 py-1.5 text-ui-xs"
          >
            <WarningCircle
              size={15}
              weight="duotone"
              className="mt-0 shrink-0 text-warning"
              aria-hidden="true"
            />
            <AlertDescription className="flex min-w-0 flex-1 flex-wrap items-center justify-between gap-2 text-ui-xs">
              <span className="min-w-0 flex-1 font-medium text-foreground">
                {waitingCount === 1
                  ? 'Action needed: 1 request is waiting for your answer'
                  : `Action needed: ${waitingCount} requests are waiting for your answer`}
              </span>
              <Button
                type="button"
                size="xs"
                variant="outline"
                onClick={jumpToAttention}
                className="shrink-0"
              >
                Jump to request
              </Button>
            </AlertDescription>
          </Alert>
        </div>
      ) : session.state === 'errored' || session.state === 'exited' ? (
        <div className="shrink-0 bg-background px-4 pb-1 max-compact:px-3">
          <Alert
            variant="destructive"
            className="mx-auto w-full max-w-[var(--chat-content-max-width)] items-center gap-1.5 px-3 py-1.5 text-ui-xs"
          >
            <WarningCircle size={14} className="mt-0 shrink-0 text-destructive" aria-hidden="true" />
            <AlertDescription className="text-ui-xs text-muted-foreground">
              {session.state === 'errored'
                ? 'The last turn ended with an error — send a follow-up message to continue.'
                : 'This session stopped — sending a message below will pick back up automatically.'}
            </AlertDescription>
          </Alert>
        </div>
      ) : null}

      <Composer
        key={`composer:${session.id}`}
        client={client}
        sessionId={session.id}
        session={session}
        messages={messages}
        busy={busy}
      />
    </main>
  );
}
