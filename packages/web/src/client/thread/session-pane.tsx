import type { AdapterSummary, Message, Session } from '@dirijen/web-sdk';
import { Alert, AlertDescription, Button, Overridable, Slot } from '@dirijen/web-sdk/ui';
import { cn } from '@dirijen/web-sdk/ui/utils';
import { WarningCircle } from '@phosphor-icons/react';
import { useEffect, useRef } from 'react';
import { useApp, useSessionSync } from '../hooks/app-context.tsx';
import type { EventHubStatus } from '../hooks/event-hub.ts';
import { useThread } from '../hooks/use-thread.ts';
import type { RightPanelId } from '../panels/panel-pins.ts';
import { sessionIsBusy, sessionTitle } from '../sidebar/session-title.ts';
import { type SplitCandidate, ThreadHeader } from './thread-header.tsx';
import { TranscriptView } from './transcript-view.tsx';

export interface PaneThreadSnapshot {
  readonly sessionId: string;
  readonly messages: readonly Message[];
  readonly title: string;
  readonly busy: boolean;
}

interface SessionPaneProps {
  readonly session: Session;
  readonly adapter: AdapterSummary | undefined;
  readonly status: EventHubStatus;
  readonly waitingCount: number;
  readonly compact: boolean;
  readonly multiPane: boolean;
  readonly isFocused: boolean;
  readonly isMaximized?: boolean | undefined;
  readonly paneNumber?: number | undefined;
  readonly hidden?: boolean | undefined;
  readonly sessionsOpen: boolean;
  readonly activePanel: RightPanelId | null;
  readonly onFocusPane: (sessionId: string) => void;
  readonly onClosePane?: (() => void) | undefined;
  readonly onToggleMaximizePane?: (() => void) | undefined;
  readonly onCreateNamedPane?: (() => void) | undefined;
  readonly onSnapshotChange: (snapshot: PaneThreadSnapshot) => void;
  readonly onToggleSessions: () => void;
  readonly onTogglePanel: (panel: RightPanelId) => void;
  readonly onDeleteSession: (session: Session) => void;
  readonly splitCandidates?: readonly SplitCandidate[] | undefined;
  readonly onSplitWithSession?: ((sessionId: string) => void) | undefined;
}

/**
 * An individual live conversation pane: header + live transcript + scoped
 * attention/status notices. Shares the single workspace composer rather than
 * owning one per pane.
 */
export function SessionPane({
  session,
  adapter,
  status,
  waitingCount,
  compact,
  multiPane,
  isFocused,
  isMaximized = false,
  paneNumber,
  hidden = false,
  sessionsOpen,
  activePanel,
  onFocusPane,
  onClosePane,
  onToggleMaximizePane,
  onCreateNamedPane,
  onSnapshotChange,
  onToggleSessions,
  onTogglePanel,
  onDeleteSession,
  splitCandidates,
  onSplitWithSession,
}: SessionPaneProps) {
  const { client, events } = useApp();
  const { upsertSession } = useSessionSync();
  const paneRef = useRef<HTMLElement>(null);

  const canPageNativeHistory = session.nativeId != null && adapter?.session.history === true;
  const thread = useThread(client, events, session.id, session.adopted === true, canPageNativeHistory);
  const title = sessionTitle(session, thread.messages);
  const busy = sessionIsBusy(session.state);

  // Sync resolved transcript/title up for DetailPanel, Composer context meter, and browser title.
  useEffect(() => {
    onSnapshotChange({
      sessionId: session.id,
      messages: thread.messages,
      title,
      busy,
    });
  }, [busy, onSnapshotChange, session.id, thread.messages, title]);

  // Acknowledge finished turns (`done` -> `idle`) when this pane is focused.
  const seenStampRef = useRef<string | null>(null);
  useEffect(() => {
    if (!isFocused || session.state !== 'done') return;
    const stamp = `${session.id}:${session.updatedAt ?? 0}`;
    if (seenStampRef.current === stamp) return;
    seenStampRef.current = stamp;
    void client
      .seen(session.id)
      .then(upsertSession)
      .catch(() => {});
  }, [client, isFocused, session.id, session.state, session.updatedAt, upsertSession]);

  const jumpToAttention = (): void => {
    const cards = paneRef.current?.querySelectorAll('[data-block="attention"]');
    const target = cards?.[cards.length - 1];
    if (target instanceof HTMLElement) {
      target.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  };

  return (
    <section
      ref={paneRef}
      aria-label={`Session pane: ${title}`}
      data-ui="session-pane"
      data-pane-session-id={session.id}
      data-pane-active={isFocused ? 'true' : 'false'}
      data-pane-maximized={isMaximized ? 'true' : 'false'}
      onPointerDownCapture={() => {
        if (!isFocused) onFocusPane(session.id);
      }}
      className={cn(
        '@container/thread relative flex h-full min-h-0 min-w-0 flex-col overflow-hidden bg-background',
        hidden ? 'hidden' : '',
      )}
    >
      {/* Active-pane accent, drawn as an overlay rather than an inset ring on the
       * section itself: an opaque child (the header's background) paints above a
       * parent's inset box-shadow, which would cut the border off along the
       * header's left and right edges. */}
      {multiPane && isFocused ? (
        <span
          aria-hidden="true"
          data-ui="pane-focus-ring"
          className="pointer-events-none absolute inset-0 z-20 ring-2 ring-inset ring-brand/70"
        />
      ) : null}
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
            showShellControls={!multiPane}
            isFocusedPane={multiPane && isFocused}
            isMaximizedPane={isMaximized}
            paneNumber={paneNumber}
            onToggleSessions={multiPane ? undefined : onToggleSessions}
            onTogglePanel={multiPane ? undefined : onTogglePanel}
            onDelete={onDeleteSession}
            onClosePane={multiPane ? onClosePane : undefined}
            onToggleMaximizePane={multiPane ? onToggleMaximizePane : undefined}
            onCreateNamedPane={multiPane ? undefined : onCreateNamedPane}
            splitCandidates={multiPane ? undefined : splitCandidates}
            onSplitWithSession={multiPane ? undefined : onSplitWithSession}
          />
        )}
      />

      {thread.error === null ? null : (
        <div className="shrink-0 border-b border-destructive/40 px-4 py-2 max-compact:px-3">
          <Alert variant="destructive" className="mx-auto max-w-[var(--chat-content-max-width)] py-2">
            <AlertDescription className="text-ui-sm">{thread.error}</AlertDescription>
          </Alert>
        </div>
      )}

      <Slot id="transcript.above" context={{ session, busy, messages: thread.messages }} />
      <TranscriptView
        key={`transcript:${session.id}`}
        messages={thread.messages}
        loading={thread.loading}
        busy={busy}
        hasOlder={thread.hasOlder}
        resolveAttachmentUrl={client.attachmentUrl}
        loadingOlder={thread.loadingOlder}
        onLoadOlder={thread.loadOlder}
      />
      <Slot id="transcript.below" context={{ session, busy, messages: thread.messages }} />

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
    </section>
  );
}
