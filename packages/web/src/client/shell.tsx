import { useCallback, useState } from 'react';
import { Group, Panel, Separator } from 'react-resizable-panels';
import type { Session } from '../shared/api.ts';
import { useApp } from './hooks/app-context.tsx';
import { useAttention } from './hooks/use-attention.ts';
import { useCompactViewport } from './hooks/use-compact-viewport.ts';
import { useEventStatus } from './hooks/event-hub.ts';
import { useSessions } from './hooks/use-sessions.ts';
import { useShellLayout } from './hooks/use-shell-layout.ts';
import { useThread } from './hooks/use-thread.ts';
import { AttentionSlotProvider, type AttentionSlot } from './thread/attention-inline.tsx';
import { DetailPanel } from './thread/detail-panel.tsx';
import { SessionsSidebar } from './thread/sessions-sidebar.tsx';
import { sessionTitle } from './thread/session-title.ts';
import { ThreadPane } from './thread/thread-pane.tsx';
import { Sheet } from '@/components/ui/sheet.tsx';

/** Panel ids double as the persisted-split keys, so a saved layout survives. */
const PANEL_IDS = { sessions: 'sessions', main: 'main', detail: 'detail' } as const;

/** Default split, used when nothing usable has been saved. Sums to 100. */
const DEFAULT_SIZES = { sessions: 20, main: 56, detail: 24 } as const;

interface ShellProps {
  selectedId: string | null;
  onSelect: (sessionId: string | null) => void;
}

/**
 * The three-region shell (PLAN §4.3):
 *
 *   sessions sidebar · main column (header → thread → composer) · detail panel
 *
 * On a wide viewport (≥900px) the three regions are docked, resizable panels and
 * the split is persisted under a `dirijen-web:` key. On a compact viewport
 * (≤720px, or a short landscape window) the main column fills the screen and the
 * two side regions become overlay drawers — one rule, from the reference's
 * `responsive.ts`, shared with the CSS breakpoint tokens.
 */
export function Shell({ selectedId, onSelect }: ShellProps) {
  const { client, events } = useApp();
  const compact = useCompactViewport();
  const status = useEventStatus(events);
  const { layout, remember } = useShellLayout();

  const sessionsState = useSessions(client, events);
  const attention = useAttention(client, events);
  const thread = useThread(client, events, selectedId);

  const [sessionsOpen, setSessionsOpen] = useState(false);
  const [detailOpen, setDetailOpen] = useState(false);

  const session: Session | undefined =
    selectedId === null
      ? undefined
      : (sessionsState.sessions.find((candidate) => candidate.id === selectedId) ??
        // A session created moments ago may not be in the list yet; the thread
        // still renders, it just has fewer facts until the list converges.
        undefined);

  const workspace = sessionsState.workspaces.find((candidate) => candidate.id === session?.workspaceId);
  const title = session === undefined ? 'Dirijen' : sessionTitle(session, thread.messages);

  const rememberLayout = useCallback(
    (next: Record<string, number>) => {
      // Only user-driven, settled layouts are worth storing.
      remember(next);
    },
    [remember],
  );

  /** The inline attention card's capability: live request lookup + answer. */
  const attentionSlot: AttentionSlot = {
    lookup: (requestId) => attention.byId(requestId),
    answer: (requestId, body) => attention.answer(requestId, body),
  };

  const onboarding = {
    adapters: sessionsState.adapters,
    sessions: sessionsState.sessions as Session[],
    refreshing: sessionsState.loading,
    onRefresh: sessionsState.refresh,
    // Creating a conversation should OPEN it: refresh the list so the sidebar has
    // the new session, then select it so the user is not left hunting for it.
    onSessionCreated: (created: Session) => {
      sessionsState.refresh();
      onSelect(created.id);
    },
  };

  const mainPane = (
    <ThreadPane
      session={session}
      title={title}
      messages={thread.messages}
      loading={thread.loading}
      error={thread.error}
      status={status}
      onResync={thread.refresh}
      hasSessions={sessionsState.sessions.length > 0}
      onboarding={onboarding}
      onOpenSessions={compact ? () => setSessionsOpen(true) : undefined}
      onOpenDetail={compact ? () => setDetailOpen(true) : undefined}
    />
  );

  const sidebar = (
    <SessionsSidebar
      sessions={sessionsState.sessions}
      workspaces={sessionsState.workspaces}
      pending={attention.pending}
      selectedId={selectedId}
      loading={sessionsState.loading}
      error={sessionsState.error}
      onSelect={(id) => onSelect(id)}
      onRefresh={sessionsState.refresh}
      onNavigated={compact ? () => setSessionsOpen(false) : undefined}
    />
  );

  const detail = <DetailPanel session={session} workspace={workspace} pending={attention.pending} />;

  return (
    <AttentionSlotProvider slot={attentionSlot}>
      <div className="flex h-dvh w-full flex-col overflow-hidden bg-background text-foreground">
        {compact ? (
          <>
            <div className="min-h-0 flex-1">{mainPane}</div>
            <Sheet
              open={sessionsOpen}
              onOpenChange={setSessionsOpen}
              side="left"
              aria-label="Conversations"
            >
              <div className="h-full min-h-0">{sidebar}</div>
            </Sheet>
            <Sheet open={detailOpen} onOpenChange={setDetailOpen} side="right" aria-label="Details">
              <div className="h-full min-h-0">{detail}</div>
            </Sheet>
          </>
        ) : (
          <Group
            id="dirijen-shell"
            orientation="horizontal"
            className="min-h-0 flex-1"
            {...(layout === null ? {} : { defaultLayout: layout })}
            onLayoutChanged={(next, meta) => {
              if (meta.isUserInteraction) rememberLayout(meta.requestedLayout ?? next);
            }}
          >
            <Panel
              id={PANEL_IDS.sessions}
              defaultSize={`${DEFAULT_SIZES.sessions}`}
              minSize="14"
              maxSize="34"
              className="min-w-0"
            >
              {sidebar}
            </Panel>
            <Separator className="w-px bg-border transition-colors hover:bg-ring/60 active:bg-ring" />
            <Panel id={PANEL_IDS.main} defaultSize={`${DEFAULT_SIZES.main}`} minSize="34" className="min-w-0">
              {mainPane}
            </Panel>
            <Separator className="w-px bg-border transition-colors hover:bg-ring/60 active:bg-ring" />
            <Panel
              id={PANEL_IDS.detail}
              defaultSize={`${DEFAULT_SIZES.detail}`}
              minSize="16"
              maxSize="38"
              className="min-w-0"
            >
              {detail}
            </Panel>
          </Group>
        )}
      </div>
    </AttentionSlotProvider>
  );
}