import { Warning, WarningCircle } from '@phosphor-icons/react';
import { Button } from '@/components/ui/button.tsx';
import type { Message, Session } from '../../shared/api.ts';
import { useApp } from '../hooks/app-context.tsx';
import type { EventHubStatus } from '../hooks/event-hub.ts';
import { Composer } from './composer.tsx';
import { OnboardingState } from './onboarding-state.tsx';
import { sessionIsBusy } from './session-title.ts';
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
  hasOlder?: boolean;
  loadingOlder?: boolean;
  onLoadOlder?: (() => void) | undefined;
  /** Sessions list facts, needed only by the zero-session onboarding state. */
  hasSessions: boolean;
  onboarding: {
    adapters: Parameters<typeof OnboardingState>[0]['adapters'];
    sessions: Parameters<typeof OnboardingState>[0]['sessions'];
    serverCwd?: string;
    recentFolders?: readonly string[];
    refreshing: boolean;
    onRefresh: () => void;
    onCreate?: (() => void) | undefined;
    onResume?: (() => void) | undefined;
    /** Select a session the onboarding form just created. */
    onSessionCreated: Parameters<typeof OnboardingState>[0]['onSessionCreated'];
  };
  sessionsOpen?: boolean;
  detailOpen?: boolean;
  logsOpen?: boolean;
  onToggleSessions?: (() => void) | undefined;
  onToggleDetail?: (() => void) | undefined;
  onToggleLogs?: (() => void) | undefined;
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
  hasOlder,
  loadingOlder,
  onLoadOlder,
  hasSessions,
  onboarding,
  sessionsOpen = false,
  detailOpen = false,
  logsOpen = false,
  onToggleSessions,
  onToggleDetail,
  onToggleLogs,
  onDeleteSession,
}: ThreadPaneProps) {
  const { client } = useApp();

  if (session === undefined) {
    return (
      <div className="flex h-full min-h-0 flex-col bg-background">
        <ThreadHeader
          session={undefined}
          title={hasSessions ? 'Dirijen' : 'Welcome'}
          status={status}
          sessionsOpen={sessionsOpen}
          detailOpen={detailOpen}
          logsOpen={logsOpen}
          onToggleSessions={onToggleSessions}
          onToggleDetail={onToggleDetail}
          onToggleLogs={onToggleLogs}
        />
        <div className="flex min-h-0 flex-1 items-center justify-center overflow-y-auto">
          <OnboardingState
            adapters={onboarding.adapters}
            sessions={onboarding.sessions}
            serverCwd={onboarding.serverCwd}
            recentFolders={onboarding.recentFolders}
            refreshing={onboarding.refreshing}
            onRefresh={onboarding.onRefresh}
            onCreate={onboarding.onCreate}
            onResume={onboarding.onResume}
            onSessionCreated={onboarding.onSessionCreated}
          />
        </div>
      </div>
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
    <div className="flex h-full min-h-0 flex-col bg-background">
      <ThreadHeader
        session={session}
        title={title}
        status={status}
        waitingCount={waitingCount}
        sessionsOpen={sessionsOpen}
        detailOpen={detailOpen}
        logsOpen={logsOpen}
        onToggleSessions={onToggleSessions}
        onToggleDetail={onToggleDetail}
        onToggleLogs={onToggleLogs}
        onDelete={onDeleteSession}
      />
      {error === null ? null : (
        <div role="alert" className="border-b border-destructive/40 px-4 py-2 text-ui-sm text-destructive">
          {error}
        </div>
      )}
      <TranscriptView
        messages={messages}
        loading={loading}
        busy={busy}
        hasOlder={hasOlder}
        loadingOlder={loadingOlder}
        onLoadOlder={onLoadOlder}
      />

      {waitingCount > 0 ? (
        <div className="shrink-0 bg-background px-4 pb-1 max-compact:px-3">
          <div className="mx-auto flex w-full max-w-[var(--chat-content-max-width)] items-center justify-between gap-2 rounded-lg border border-warning/50 bg-status-warning-soft px-3 py-1.5 text-ui-xs">
            <span className="flex min-w-0 items-center gap-1.5 font-medium text-foreground">
              <Warning size={14} aria-hidden="true" className="shrink-0 text-status-warning" />
              <span className="truncate">
                {waitingCount === 1
                  ? '1 request waiting for your response'
                  : `${waitingCount} requests waiting for your response`}
              </span>
            </span>
            <Button type="button" size="xs" variant="outline" onClick={jumpToAttention}>
              Jump to request
            </Button>
          </div>
        </div>
      ) : session.state === 'errored' || session.state === 'exited' ? (
        <div className="shrink-0 bg-background px-4 pb-1 max-compact:px-3">
          <div className="mx-auto flex w-full max-w-[var(--chat-content-max-width)] items-center gap-1.5 rounded-lg border border-border bg-muted/40 px-3 py-1.5 text-ui-xs text-muted-foreground">
            <WarningCircle size={14} aria-hidden="true" className="shrink-0 text-destructive" />
            <span>
              {session.state === 'errored'
                ? 'The last turn ended with an error — send a follow-up prompt to continue.'
                : 'The harness process exited — sending a prompt will resume the conversation.'}
            </span>
          </div>
        </div>
      ) : null}

      <Composer
        key={session.id}
        client={client}
        sessionId={session.id}
        session={session}
        messages={messages}
        busy={busy}
      />
    </div>
  );
}
