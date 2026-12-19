import type { AdapterSummary, Session } from '@dirijen/web-sdk';
import {
  resolveScopedCapability,
  TextBufferCapabilityToken,
  type TranscriptViewportCapability,
  TranscriptViewportCapabilityToken,
} from '@dirijen/web-sdk/client';
import {
  Alert,
  AlertDescription,
  Button,
  Overridable,
  Slot,
  useProvideScopedCapability,
  useToast,
} from '@dirijen/web-sdk/ui';
import { cn } from '@dirijen/web-sdk/ui/utils';
import { WarningCircle } from '@phosphor-icons/react';
import { useEffect, useMemo, useRef } from 'react';
import { LiveCrewLifecycle } from '../coordination/lifecycle/live-crew-lifecycle.tsx';
import { DisplaySessionProvider } from '../display/adapter.tsx';
import { useApp, useSessionSync } from '../hooks/app-context.tsx';
import { formatGitBranchLabel, useSessionGitContext } from '../hooks/use-git-context.ts';
import { useThread } from '../hooks/use-thread.ts';
import { loadPromptInComposer } from '../lib/prompt-drafts.ts';
import { sessionIsBusy, sessionTitle } from '../sidebar/session-title.ts';
import { usePaneActions } from './pane-actions-context.tsx';
import { RunningBackgroundStrip } from './running-background-strip.tsx';
import { runningBackgroundTasks } from './running-tasks.ts';
import { type SplitCandidate, ThreadHeader } from './thread-header.tsx';
import { publishThreadMessages } from './thread-snapshot-store.ts';
import { TranscriptView, type TranscriptViewportHandle } from './transcript-view.tsx';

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

/**
 * An individual live conversation pane: header + live transcript + scoped
 * attention/status notices. Shares the single workspace composer rather than
 * owning one per pane.
 */
export function SessionPane({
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
  const { compact, onFocusPane, onClosePane, onClearSlot, onToggleMaximizePane } = usePaneActions();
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

  // Publish folded transcript to the external store for DetailPanel / ContextMeter
  // without triggering 60fps Shell / ThreadPane / Composer re-renders.
  useEffect(() => {
    publishThreadMessages(session.id, thread.messages);
  }, [session.id, thread.messages]);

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
    // Prefer the mutable message model so virtualized (>50 messages) live cards
    // are reachable even before their rows mount, and ignore settled receipts.
    let attentionMessageId: string | undefined;
    for (let index = thread.messages.length - 1; index >= 0; index -= 1) {
      const message = thread.messages[index];
      if (message?.blocks.some((block) => block.type === 'attention' && block.outcome === undefined)) {
        attentionMessageId = message.id;
        break;
      }
    }
    if (attentionMessageId !== undefined) {
      transcriptViewportRef.current?.scrollToMessage(attentionMessageId);
    }
    const liveCards = paneRef.current?.querySelectorAll(
      '[data-live="true"] [data-block="attention"], [data-live="true"][data-block="attention"]',
    );
    const target = liveCards?.[liveCards.length - 1];
    if (target instanceof HTMLElement) {
      requestAnimationFrame(() => target.scrollIntoView({ behavior: 'smooth', block: 'center' }));
    }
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
        toast.push(
          error instanceof Error ? error.message : `Could not mark task ${task.taskId} cancelled.`,
          'destructive',
        );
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
      {/* Subtle native top active-pane accent line instead of a heavy 4-sided box outline. */}
      {multiPane && isFocused ? (
        <span
          aria-hidden="true"
          data-ui="pane-focus-ring"
          className="pointer-events-none absolute inset-x-0 top-0 z-20 h-0.5 bg-brand"
        />
      ) : null}
      <Overridable
        id="thread.header"
        props={{ session, title, compact, hidden: effectiveHideHeader }}
        fallback={() => (
          <ThreadHeader
            session={session}
            title={title}
            waitingCount={waitingCount}
            showShellControls={!multiPane}
            hidden={effectiveHideHeader}
            isFocusedPane={multiPane && isFocused}
            isMaximizedPane={isMaximized}
            paneNumber={paneNumber}
            onClosePane={handleCloseThisPane}
            onToggleMaximizePane={handleToggleMaximizeThisPane}
            splitCandidates={multiPane ? undefined : splitCandidates}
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

      <LiveCrewLifecycle placement="header" sessionId={session.id} />

      <DisplaySessionProvider session={session}>
        <Slot id="transcript.above" context={{ session, busy, messages: thread.messages }} />
        <TranscriptView
          key={`transcript:${session.id}`}
          viewportRef={transcriptViewportRef}
          messages={thread.messages}
          loading={thread.loading}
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

      {runningTasks.length > 0 ? (
        <RunningBackgroundStrip
          tasks={runningTasks}
          busy={busy}
          onView={handleViewBackgroundTask}
          onMarkCancelled={handleMarkBackgroundTasksCancelled}
        />
      ) : null}

      {waitingCount > 0 ? (
        <div className="shrink-0 bg-background px-4 pb-1 max-compact:px-3">
          <Alert
            variant="warning"
            className="mx-auto w-full max-w-[var(--chat-content-max-width)] items-center justify-between gap-2 px-3 py-1.5 text-ui-xs"
          >
            <WarningCircle size={15} className="mt-0 shrink-0 text-warning" aria-hidden="true" />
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
