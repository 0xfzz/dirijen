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
  /** The thread's own re-sync, called after a prompt is accepted. */
  onResync: () => void;
  /** Sessions list facts, needed only by the zero-session onboarding state. */
  hasSessions: boolean;
  onboarding: {
    adapters: Parameters<typeof OnboardingState>[0]['adapters'];
    sessions: Parameters<typeof OnboardingState>[0]['sessions'];
    refreshing: boolean;
    onRefresh: () => void;
    /** Select a session the onboarding form just created. */
    onSessionCreated: Parameters<typeof OnboardingState>[0]['onSessionCreated'];
  };
  onOpenSessions?: (() => void) | undefined;
  onOpenDetail?: (() => void) | undefined;
}

/**
 * The main column: header → thread → composer (PLAN §4.3).
 *
 * With no session selected, or nothing to select yet, it renders a first-class
 * state instead of an empty panel — the "get started" screen is part of the
 * product, not a fallback.
 */
export function ThreadPane({
  session,
  title,
  messages,
  loading,
  error,
  status,
  onResync,
  hasSessions,
  onboarding,
  onOpenSessions,
  onOpenDetail,
}: ThreadPaneProps) {
  const { client } = useApp();

  if (session === undefined) {
    return (
      <div className="flex h-full min-h-0 flex-col bg-background">
        <ThreadHeader
          session={undefined}
          title={hasSessions ? 'Dirijen' : 'Welcome'}
          status={status}
          onOpenSessions={onOpenSessions}
          onOpenDetail={undefined}
        />
        <div className="flex min-h-0 flex-1 items-center justify-center overflow-y-auto">
          <OnboardingState
            adapters={onboarding.adapters}
            sessions={onboarding.sessions}
            refreshing={onboarding.refreshing}
            onRefresh={onboarding.onRefresh}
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
        onOpenSessions={onOpenSessions}
        onOpenDetail={onOpenDetail}
      />
      {error === null ? null : (
        <div role="alert" className="border-b border-destructive/40 px-4 py-2 text-ui-sm text-destructive">
          {error}
        </div>
      )}
      <TranscriptView messages={messages} loading={loading} />
      <Composer
        client={client}
        sessionId={session.id}
        busy={session.state === 'working' || session.state === 'starting'}
        onSubmitted={onResync}
      />
    </div>
  );
}
