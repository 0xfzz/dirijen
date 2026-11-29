import { useCallback, useEffect, useState } from 'react';
import { Group, Panel, Separator } from 'react-resizable-panels';
import { Sheet } from '@/components/ui/sheet.tsx';
import type { Session } from '../shared/api.ts';
import { useApp } from './hooks/app-context.tsx';
import { useEventStatus } from './hooks/event-hub.ts';
import { useAttention } from './hooks/use-attention.ts';
import { useCompactViewport } from './hooks/use-compact-viewport.ts';
import { useSessions } from './hooks/use-sessions.ts';
import { useShellLayout } from './hooks/use-shell-layout.ts';
import { useThread } from './hooks/use-thread.ts';
import type { ShellLayout } from './lib/shell-layout.ts';
import { type AttentionSlot, AttentionSlotProvider } from './thread/attention-inline.tsx';
import { DetailPanel } from './thread/detail-panel.tsx';
import { NewSessionDialog } from './thread/new-session-dialog.tsx';
import { PolicyDialog } from './thread/policy-dialog.tsx';
import { sessionTitle } from './thread/session-title.ts';
import { SessionsSidebar } from './thread/sessions-sidebar.tsx';
import { ThreadPane } from './thread/thread-pane.tsx';

/** Panel ids double as the persisted-split keys, so a saved layout survives. */
const PANEL_IDS = { sessions: 'sessions', main: 'main', detail: 'detail' } as const;

const DEFAULT_SIZES = { sessions: 20, detail: 26 } as const;

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function resolveGroupLayout(
  saved: ShellLayout | null,
  showSessions: boolean,
  showDetail: boolean,
): ShellLayout {
  const s = showSessions ? clamp(saved?.[PANEL_IDS.sessions] ?? DEFAULT_SIZES.sessions, 14, 34) : 0;
  const d = showDetail ? clamp(saved?.[PANEL_IDS.detail] ?? DEFAULT_SIZES.detail, 18, 38) : 0;
  const m = Math.max(30, 100 - s - d);
  const out: Record<string, number> = { [PANEL_IDS.main]: m };
  if (showSessions) out[PANEL_IDS.sessions] = s;
  if (showDetail) out[PANEL_IDS.detail] = d;
  return out;
}

interface ShellProps {
  selectedId: string | null;
  onSelect: (sessionId: string | null) => void;
}

/**
 * The three-region shell:
 *
 *   sessions sidebar (collapsible) · main thread · inspector (toggleable)
 *
 * On wide viewports, the sessions sidebar starts open and the inspector starts
 * collapsed so the reading column gets calm breathing room; both are toggleable
 * from the header and resizable with persisted widths. On compact viewports,
 * both side regions become overlay sheets.
 */
export function Shell({ selectedId, onSelect }: ShellProps) {
  const { client, events } = useApp();
  const compact = useCompactViewport();
  const status = useEventStatus(events);
  const { layout, remember } = useShellLayout();

  const sessionsState = useSessions(client, events);
  const attention = useAttention(client, events);
  const thread = useThread(client, events, selectedId);

  const [sessionsOpen, setSessionsOpen] = useState(!compact);
  const [detailOpen, setDetailOpen] = useState(false);
  const [newSessionOpen, setNewSessionOpen] = useState(false);
  const [newSessionTab, setNewSessionTab] = useState<'create' | 'import'>('create');
  const [policyOpen, setPolicyOpen] = useState(false);

  // Crossing wide -> compact closes both drawers so nothing stays trapped open.
  useEffect(() => {
    if (compact) {
      setSessionsOpen(false);
      setDetailOpen(false);
    }
  }, [compact]);

  const session: Session | undefined =
    selectedId === null
      ? undefined
      : (sessionsState.sessions.find((candidate) => candidate.id === selectedId) ?? undefined);

  const workspace = sessionsState.workspaces.find((candidate) => candidate.id === session?.workspaceId);
  const title = session === undefined ? 'Dirijen' : sessionTitle(session, thread.messages);
  const waitingCount =
    session === undefined
      ? 0
      : attention.pending.filter(
          (req) =>
            req.sessionId === session.id && (req.expiresAt === undefined || req.expiresAt > Date.now()),
        ).length;

  const rememberLayout = useCallback(
    (next: Record<string, number>) => {
      remember({ ...(layout ?? {}), ...next });
    },
    [layout, remember],
  );

  const openNewSession = useCallback((tab: 'create' | 'import' = 'create') => {
    setNewSessionTab(tab);
    setNewSessionOpen(true);
  }, []);

  const attentionSlot: AttentionSlot = {
    lookup: (requestId) => attention.byId(requestId),
    answer: (requestId, body) => attention.answer(requestId, body),
  };

  const onboarding = {
    adapters: sessionsState.adapters,
    sessions: sessionsState.sessions as Session[],
    refreshing: sessionsState.loading,
    onRefresh: sessionsState.refresh,
    onCreate: () => openNewSession('create'),
    onImport: () => openNewSession('import'),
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
      waitingCount={waitingCount}
      onResync={thread.refresh}
      hasSessions={sessionsState.sessions.length > 0}
      onboarding={onboarding}
      sessionsOpen={sessionsOpen}
      detailOpen={detailOpen}
      onToggleSessions={() => setSessionsOpen((open) => !open)}
      onToggleDetail={() => setDetailOpen((open) => !open)}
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
      onCreate={() => openNewSession('create')}
      onOpenPolicy={() => setPolicyOpen(true)}
      onNavigated={compact ? () => setSessionsOpen(false) : undefined}
    />
  );

  const detail = (
    <DetailPanel
      session={session}
      workspace={workspace}
      pending={attention.pending}
      onClose={() => setDetailOpen(false)}
      onOpenPolicy={() => setPolicyOpen(true)}
    />
  );

  const showGroup = !compact && (sessionsOpen || detailOpen);
  const groupKey = `${sessionsOpen ? 's' : ''}-${detailOpen ? 'd' : ''}`;

  return (
    <AttentionSlotProvider slot={attentionSlot}>
      <div className="flex h-dvh w-full flex-col overflow-hidden bg-background text-foreground">
        {compact ? (
          <>
            <div className="min-h-0 flex-1">{mainPane}</div>
            <Sheet open={sessionsOpen} onOpenChange={setSessionsOpen} side="left" aria-label="Conversations">
              <div className="h-full min-h-0">{sidebar}</div>
            </Sheet>
            <Sheet open={detailOpen} onOpenChange={setDetailOpen} side="right" aria-label="Inspector">
              <div className="h-full min-h-0">{detail}</div>
            </Sheet>
          </>
        ) : showGroup ? (
          <Group
            key={groupKey}
            id="dirijen-shell"
            orientation="horizontal"
            className="min-h-0 flex-1"
            defaultLayout={resolveGroupLayout(layout, sessionsOpen, detailOpen)}
            onLayoutChanged={(next, meta) => {
              if (meta.isUserInteraction) rememberLayout(meta.requestedLayout ?? next);
            }}
          >
            {sessionsOpen ? (
              <>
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
              </>
            ) : null}

            <Panel id={PANEL_IDS.main} minSize="34" className="min-w-0">
              {mainPane}
            </Panel>

            {detailOpen ? (
              <>
                <Separator className="w-px bg-border transition-colors hover:bg-ring/60 active:bg-ring" />
                <Panel
                  id={PANEL_IDS.detail}
                  defaultSize={`${DEFAULT_SIZES.detail}`}
                  minSize="18"
                  maxSize="38"
                  className="min-w-0"
                >
                  {detail}
                </Panel>
              </>
            ) : null}
          </Group>
        ) : (
          <div className="min-h-0 flex-1">{mainPane}</div>
        )}
      </div>

      <NewSessionDialog
        open={newSessionOpen}
        onOpenChange={setNewSessionOpen}
        initialTab={newSessionTab}
        onCreated={(created) => {
          sessionsState.refresh();
          onSelect(created.id);
        }}
      />

      <PolicyDialog open={policyOpen} onOpenChange={setPolicyOpen} sessionId={session?.id} />
    </AttentionSlotProvider>
  );
}
