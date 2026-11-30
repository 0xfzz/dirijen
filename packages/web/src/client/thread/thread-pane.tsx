import type { Message, Session } from '../../shared/api.ts';
import { useApp } from '../hooks/app-context.tsx';
import type { EventHubStatus } from '../hooks/event-hub.ts';
import { Composer } from './composer.tsx';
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
  /** The thread's own re-sync, called after a prompt is accepted. */
  onResync: () => void;
  hasOlder?: boolean;
  loadingOlder?: boolean;
  onLoadOlder?: (() => void) | undefined;
  /** Sessions list facts, needed only by the zero-session onboarding state. */
  hasSessions: boolean;
  onboarding: {
    adapters: Parameters<typeof OnboardingState>[0]['adapters'];
    sessions: Parameters<typeof OnboardingState>[0]['sessions'];
    refreshing: boolean;
    onRefresh: () => void;
    onCreate?: (() => void) | undefined;
    /** Select a session the onboarding form just created. */
    onSessionCreated: Parameters<typeof OnboardingState>[0]['onSessionCreated'];
  };
  sessionsOpen?: boolean;
  detailOpen?: boolean;
  onToggleSessions?: (() => void) | undefined;
  onToggleDetail?: (() => void) | undefined;
}

/**
 * The main column: header → thread → composer.
 */
export function ThreadPane({
  session,
  title,
  messages,
  loading,
  error,
  status,
  waitingCount = 0,
  onResync,
  hasOlder,
  loadingOlder,
  onLoadOlder,
  hasSessions,
  onboarding,
  sessionsOpen = false,
  detailOpen = false,
  onToggleSessions,
  onToggleDetail,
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
          onToggleSessions={onToggleSessions}
          onToggleDetail={onToggleDetail}
        />
        <div className="flex min-h-0 flex-1 items-center justify-center overflow-y-auto">
          <OnboardingState
            adapters={onboarding.adapters}
            sessions={onboarding.sessions}
            refreshing={onboarding.refreshing}
            onRefresh={onboarding.onRefresh}
            onCreate={onboarding.onCreate}
            onSessionCreated={onboarding.onSessionCreated}
          />
        </div>
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col bg-background">
      <ThreadHeader
        session={session}
        title={title}
        status={status}
        waitingCount={waitingCount}
        sessionsOpen={sessionsOpen}
        detailOpen={detailOpen}
        onToggleSessions={onToggleSessions}
        onToggleDetail={onToggleDetail}
      />
      {error === null ? null : (
        <div role="alert" className="border-b border-destructive/40 px-4 py-2 text-ui-sm text-destructive">
          {error}
        </div>
      )}
      <TranscriptView
        messages={messages}
        loading={loading}
        hasOlder={hasOlder}
        loadingOlder={loadingOlder}
        onLoadOlder={onLoadOlder}
      />
      <Composer
        key={session.id}
        client={client}
        sessionId={session.id}
        session={session}
        messages={messages}
        busy={session.state === 'working' || session.state === 'starting'}
        onSubmitted={onResync}
      />
    </div>
  );
}
