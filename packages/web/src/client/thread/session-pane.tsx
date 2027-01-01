import type { AdapterSummary, Session } from '@dirijen/web-sdk';
import {
  describeError,
  resolveScopedCapability,
  TextBufferCapabilityToken,
  type TranscriptViewportCapability,
  TranscriptViewportCapabilityToken,
} from '@dirijen/web-sdk/client';
import {
  Alert,
  AlertDescription,
  Button,
  defineSurface,
  Slot,
  useProvideScopedCapability,
  useToast,
} from '@dirijen/web-sdk/ui';
import { cn } from '@dirijen/web-sdk/ui/utils';
import { ArrowsClockwise, WarningCircle } from '@phosphor-icons/react';
import { lazy, Suspense, useEffect, useMemo, useRef } from 'react';
import { TeamBarSlot } from '../coordination/team-bar/team-bar-slot.tsx';
import { DisplaySessionProvider } from '../display/adapter.tsx';
import { useApp, useSessionSync } from '../hooks/app-context.tsx';
import { formatGitBranchLabel, useSessionGitContext } from '../hooks/use-git-context.ts';
import { useThread } from '../hooks/use-thread.ts';
import { loadPromptInComposer } from '../lib/prompt-drafts.ts';
import { sessionIsBusy, sessionTitle } from '../sidebar/session-title.ts';
import { usePaneActions } from './pane-actions-context.tsx';
import { runningBackgroundTasks } from './running-tasks.ts';
import type { SplitCandidate } from './thread-header.tsx';
import { ThreadHeaderSurface } from './thread-header-surface.tsx';
import { TranscriptView, type TranscriptViewportHandle } from './transcript-view.tsx';

// Only shown while a background task runs, so it stays out of the eager shell budget.
const RunningBackgroundStrip = lazy(() =>
  import('./running-background-strip.tsx').then((module) => ({ default: module.RunningBackgroundStrip })),
);

export interface PaneThreadSnapshot {
  readonly sessionId: string;
  readonly title: string;
  readonly busy: boolean;
}

interface SessionPaneProps {
  readonly session: Session;
  readonly adapter: AdapterSummary | undefined;
  readonly waitingCount: number;
  readonly multiPane: boolean;
  readonly isFocused: boolean;
  readonly isMaximized?: boolean | undefined;
  readonly paneNumber?: number | undefined;
  readonly slotIndex?: number | undefined;
  readonly hidden?: boolean | undefined;
  readonly hideHeader?: boolean | undefined;
  readonly splitCandidates?: readonly SplitCandidate[] | undefined;
  readonly onSnapshotChange: (snapshot: PaneThreadSnapshot) => void;
}

export const SessionPane = defineSurface('thread.session', SessionPaneView);

/**
 * An individual live conversation pane: header + live transcript + scoped
 * attention/status notices. Shares the single workspace composer rather than
 * owning one per pane.
 */
function SessionPaneView({
  session,
  adapter,
  waitingCount,
  multiPane,
  isFocused,
  isMaximized = false,
  paneNumber,
  slotIndex,
  hidden = false,
  hideHeader,
  splitCandidates,
  onSnapshotChange,
}: SessionPaneProps) {
  const { compact, status, onFocusPane, onClosePane, onClearSlot, onToggleMaximizePane } = usePaneActions();
  const effectiveHideHeader = hideHeader ?? (compact && multiPane);
  const toast = useToast();
  const { client, events } = useApp();
  const { upsertSession } = useSessionSync();
  const paneRef = useRef<HTMLElement>(null);

  const canPageNativeHistory = session.nativeId != null && adapter?.session.history === true;
  const thread = useThread(client, events, session.id, session.adopted === true, canPageNativeHistory);
  const title = sessionTitle(session, thread.messages);
  const busy = sessionIsBusy(session.state);
  const { gitContext } = useSessionGitContext(session);

  // Starter prompts from the blank-thread canvas land in this session's own
  // composer draft (scoped capability), never a sibling pane's.
  const handleSelectStarter = (prompt: string): void => {
    const buffer = resolveScopedCapability(TextBufferCapabilityToken, {
      workspaceId: session.workspaceId,
      sessionId: session.id,
      surface: 'composer',
    });
    if (buffer === undefined) {
      loadPromptInComposer(prompt);
      return;
    }
    if (buffer.getSnapshot().text.trim() === '') {
      buffer.replace(prompt);
    } else {
      buffer.append(prompt);
    }
    buffer.focus();
  };

  // Sync resolved title/busy up for DetailPanel, Composer target strip, and browser title.
  useEffect(() => {
    onSnapshotChange({
      sessionId: session.id,
      title,
      busy,
    });
  }, [busy, onSnapshotChange, session.id, title]);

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

  // The transcript hands back its own handle, so the capability cannot drift from
  // the DOM the transcript actually renders.
  const transcriptViewportRef = useRef<TranscriptViewportHandle | null>(null);

  const jumpToAttention = (): void => {
    // The transcript handle resolves the latest unresolved attention block from
    // the immutable message model, so virtualized rows remain reachable.
    transcriptViewportRef.current?.scrollToAttention();
  };

  const transcriptViewport = useMemo<TranscriptViewportCapability>(
    () => ({
      scrollToBottom: () => transcriptViewportRef.current?.scrollToBottom(),
      scrollToMessage: (messageId) => transcriptViewportRef.current?.scrollToMessage(messageId),
    }),
    [],
  );

  useProvideScopedCapability(TranscriptViewportCapabilityToken, transcriptViewport, {
    workspaceId: session.workspaceId,
    sessionId: session.id,
    surface: 'transcript',
  });

  const handleCloseThisPane = multiPane
    ? () => {
        if (onClearSlot !== undefined && slotIndex !== undefined) {
          onClearSlot(slotIndex);
        } else {
          onClosePane(session.id);
        }
      }
    : undefined;

  const handleToggleMaximizeThisPane =
    multiPane && onToggleMaximizePane !== undefined ? () => onToggleMaximizePane(session.id) : undefined;

  // Background tasks still marked running: the strip below the transcript
  // (same slot as the waiting/error strips) summarises them and carries the
  // live-vs-stale diagnosis. Derived from the same fold the rows render.
  const runningTasks = useMemo(() => runningBackgroundTasks(thread.messages), [thread.messages]);

  const handleViewBackgroundTask = (task: { taskId: string }): void => {
    transcriptViewportRef.current?.scrollToBackgroundTask(task.taskId);
  };

  const handleMarkBackgroundTasksCancelled = async (tasks: readonly { taskId: string }[]): Promise<void> => {
    // Sequential: each reconciliation publishes its finish, which folds back
    // and shrinks the strip; one failure is reported once, not per task.
    for (const task of tasks) {
      try {
        await client.stopTask(session.id, task.taskId);
      } catch (error) {
        toast.push(describeError(error, `Could not mark task ${task.taskId} cancelled.`), 'destructive');
        return;
      }
    }
  };

  return (
    <section
      ref={paneRef}
      aria-label={`Session pane: ${title}`}
      data-ui="session-pane"
      data-pane-session-id={session.id}
      data-thread-container=""
      data-pane-active={isFocused ? 'true' : 'false'}
      data-pane-maximized={isMaximized ? 'true' : 'false'}
      onPointerDownCapture={() => {
        if (!isFocused) onFocusPane(session.id);
      }}
      onFocusCapture={() => {
        if (!isFocused) onFocusPane(session.id);
      }}
      className={cn(
        'group/pane @container/thread relative flex h-full min-h-0 min-w-0 flex-col overflow-hidden bg-background transition-opacity duration-(--duration-fast)',
        hidden ? 'hidden' : '',
      )}
    >
      <ThreadHeaderSurface
        session={session}
        title={title}
        compact={compact}
        hidden={effectiveHideHeader}
        waitingCount={waitingCount}
        showShellControls={!multiPane}
        isFocusedPane={multiPane && isFocused}
        isMaximizedPane={isMaximized}
        paneNumber={paneNumber}
        onClosePane={handleCloseThisPane}
        onToggleMaximizePane={handleToggleMaximizeThisPane}
        splitCandidates={multiPane ? undefined : splitCandidates}
        onJumpToAttention={jumpToAttention}
      />

      <TeamBarSlot sessionId={session.id} offline={!status.connected && (!multiPane || isFocused)} />

      {thread.error !== null && (thread.messages.length > 0 || thread.loading) ? (
        <div className="shrink-0 border-b border-destructive-border px-4 py-2 max-compact:px-3">
          <Alert
            variant="destructive"
            className="mx-auto max-w-(--chat-content-max-width) items-center gap-2 py-2"
          >
            <WarningCircle size={15} className="mt-0 shrink-0 text-destructive" aria-hidden="true" />
            <AlertDescription className="flex min-w-0 flex-1 flex-wrap items-center justify-between gap-2 text-ui-sm">
              <span className="min-w-0 flex-1">{thread.error}</span>
              <Button
                type="button"
                size="xs"
                variant="outline"
                onClick={thread.refresh}
                className="shrink-0 touch-or-compact:min-h-9"
              >
                Retry
              </Button>
            </AlertDescription>
          </Alert>
        </div>
      ) : null}

      {thread.error !== null && thread.messages.length === 0 && !thread.loading ? (
        <div
          data-ui="conversation-unavailable"
          className="flex min-h-0 flex-1 items-center justify-center p-6 max-compact:items-start max-compact:p-4"
        >
          <div className="flex w-full max-w-lg flex-col items-center gap-3 rounded-xl border border-border bg-sidebar p-5 text-center">
            <WarningCircle size={24} className="shrink-0 text-destructive" aria-hidden="true" />
            <div className="space-y-1">
              <h2 className="text-ui-md font-semibold text-foreground">Conversation unavailable</h2>
              <p className="type-caption text-muted-foreground">{thread.error}</p>
            </div>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={thread.refresh}
              className="mt-1 h-8 gap-1.5 bg-card px-3 text-ui-xs touch-or-compact:min-h-11"
            >
              <ArrowsClockwise size={13} aria-hidden="true" />
              <span>Try again</span>
            </Button>
          </div>
        </div>
      ) : (
        <DisplaySessionProvider session={session}>
          <Slot id="transcript.above" context={{ session, busy, messages: thread.messages }} />
          <TranscriptView
            key={`transcript:${session.id}`}
            viewportRef={transcriptViewportRef}
            messages={thread.messages}
            loading={thread.loading}
            error={thread.error}
            busy={busy}
            hasOlder={thread.hasOlder}
            initialVisibleCount={multiPane && compact ? 12 : undefined}
            resolveAttachmentUrl={client.attachmentUrl}
            loadingOlder={thread.loadingOlder}
            onLoadOlder={thread.loadOlder}
            session={session}
            emptyBranchLabel={formatGitBranchLabel(gitContext)}
            emptyDirtyCount={gitContext?.changedCount ?? 0}
            onSelectStarter={handleSelectStarter}
          />
          <Slot id="transcript.below" context={{ session, busy, messages: thread.messages }} />
        </DisplaySessionProvider>
      )}

      {runningTasks.length > 0 ? (
        <Suspense fallback={null}>
          <RunningBackgroundStrip
            tasks={runningTasks}
            busy={busy}
            onView={handleViewBackgroundTask}
            onMarkCancelled={handleMarkBackgroundTasksCancelled}
          />
        </Suspense>
      ) : null}

      {/* Waiting requests surface as the header's "N waiting" pill, not a strip. */}
      {(session.state === 'errored' &&
        !thread.messages
          .at(-1)
          ?.blocks.some(
            (block) => block.type === 'error' || (block.type === 'tool_call' && block.status === 'failed'),
          )) ||
      session.state === 'exited' ? (
        <div className="shrink-0 bg-background px-4 pb-1 max-compact:px-3">
          <Alert
            variant="destructive"
            className="mx-auto w-full max-w-(--chat-content-max-width) items-center gap-1.5 px-3 py-1.5 text-ui-xs"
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
