import type { Session, Workspace } from '@dirijen/web-sdk';
import type { ShellLayout } from '@dirijen/web-sdk/client';
import { useCompactViewport } from '@dirijen/web-sdk/client/hooks/use-compact-viewport';
import { useShellLayout } from '@dirijen/web-sdk/client/hooks/use-shell-layout';
import { Overridable, Sheet, Slot, useToast } from '@dirijen/web-sdk/ui';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Group, Panel, Separator } from 'react-resizable-panels';
import { SelectionMentionAction } from '@/files/selection-mention-action.tsx';
import { SessionSyncProvider, useApp } from './hooks/app-context.tsx';
import { useEventStatus } from './hooks/event-hub.ts';
import { useAttention } from './hooks/use-attention.ts';
import { useSessions } from './hooks/use-sessions.ts';
import { useThread } from './hooks/use-thread.ts';
import { DetailPanel, type InspectorTab } from './panels/detail-panel.tsx';
import { PolicyDialog } from './panels/policy-dialog.tsx';
import { defaultInspectorPanelRegistry } from './panels/registry.tsx';
import { forgetSessionTitle, sessionListTitle, sessionTitle } from './sidebar/session-title.ts';
import { SessionsSidebar } from './sidebar/sessions-sidebar.tsx';
import { WorkspaceDialog } from './sidebar/workspace-dialog.tsx';
import { WorktreeDialog } from './sidebar/worktree-dialog.tsx';
import { type AttentionSlot, AttentionSlotProvider } from './thread/attention-inline.tsx';
import { DeleteSessionDialog } from './thread/controls/delete-dialog.tsx';
import { refusalOf } from './thread/controls/refusal.tsx';
import { RenameDialog } from './thread/controls/rename-dialog.tsx';
import type { NewSessionDraft } from './thread/onboarding-state.tsx';
import { ThreadPane } from './thread/thread-pane.tsx';

/** Panel ids double as the persisted-split keys, so a saved layout survives. */
const PANEL_IDS = { sessions: 'sessions', main: 'main', detail: 'detail' } as const;

const DEFAULT_SIZES = { sessions: 20, detail: 26, wideDetail: 52 } as const;

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function resolveGroupLayout(
  saved: ShellLayout | null,
  showSessions: boolean,
  showDetail: boolean,
  wideDetail = false,
): ShellLayout {
  const s = showSessions ? clamp(saved?.[PANEL_IDS.sessions] ?? DEFAULT_SIZES.sessions, 14, 34) : 0;
  const fallbackDetail = wideDetail ? DEFAULT_SIZES.wideDetail : DEFAULT_SIZES.detail;
  const d = showDetail ? clamp(saved?.[PANEL_IDS.detail] ?? fallbackDetail, 20, 72) : 0;
  const m = Math.max(20, 100 - s - d);
  const out: Record<string, number> = { [PANEL_IDS.main]: m };
  if (showSessions) out[PANEL_IDS.sessions] = s;
  if (showDetail) out[PANEL_IDS.detail] = d;
  return out;
}

interface ShellProps {
  selectedId: string | null;
  onSelect: (sessionId: string | null) => void;
  onOpenPlugins?: (() => void) | undefined;
  onOpenGallery?: (() => void) | undefined;
  onLogout?: (() => void) | undefined;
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
export function Shell({ selectedId, onSelect, onOpenPlugins, onOpenGallery, onLogout }: ShellProps) {
  const { client, events } = useApp();
  const toast = useToast();
  const compact = useCompactViewport();
  const status = useEventStatus(events);
  const { layout, remember } = useShellLayout();

  const sessionsState = useSessions(client, events);

  const allSessions = useMemo(
    () => [...sessionsState.sessions, ...sessionsState.archivedSessions],
    [sessionsState.archivedSessions, sessionsState.sessions],
  );

  const attention = useAttention(client, events, sessionsState.adapters, allSessions);

  const session: Session | undefined =
    selectedId === null
      ? undefined
      : (allSessions.find((candidate) => candidate.id === selectedId) ?? undefined);

  const adapter = session
    ? sessionsState.adapters.find((candidate) => candidate.id === session.adapterId)
    : undefined;
  const canPageNativeHistory = session?.nativeId != null && adapter?.session.history === true;
  const thread = useThread(client, events, selectedId, session?.adopted === true, canPageNativeHistory);

  const [sessionsOpen, setSessionsOpen] = useState(!compact);
  const [detailOpen, setDetailOpen] = useState(false);
  const [detailTab, setDetailTab] = useState<InspectorTab>('overview');
  const [detailMaximized, setDetailMaximized] = useState(false);
  const [newSessionDraft, setNewSessionDraft] = useState<NewSessionDraft>({ nonce: 0, tab: 'new' });
  const [workspaceDialog, setWorkspaceDialog] = useState<{
    open: boolean;
    workspace: Workspace | null;
  }>({ open: false, workspace: null });
  const [worktreeTarget, setWorktreeTarget] = useState<Workspace | null>(null);
  const [policyOpen, setPolicyOpen] = useState(false);
  const [renameTarget, setRenameTarget] = useState<Session | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Session | null>(null);

  // Crossing wide -> compact closes both drawers so nothing stays trapped open.
  useEffect(() => {
    if (compact) {
      setSessionsOpen(false);
      setDetailOpen(false);
      setDetailMaximized(false);
    }
  }, [compact]);

  // Clear stale/deleted session selections once sessions finish loading.
  useEffect(() => {
    if (sessionsState.loading || sessionsState.error !== null || selectedId === null) return;
    if (session === undefined) onSelect(null);
  }, [onSelect, selectedId, session, sessionsState.error, sessionsState.loading]);

  // Acknowledge finished turns (`done` -> `idle`) when the user is viewing them.
  const seenStampRef = useRef<string | null>(null);
  useEffect(() => {
    if (session === undefined || session.state !== 'done') return;
    const stamp = `${session.id}:${session.updatedAt ?? 0}`;
    if (seenStampRef.current === stamp) return;
    seenStampRef.current = stamp;
    void client
      .seen(session.id)
      .then(sessionsState.upsertSession)
      .catch(() => {});
  }, [client, session, sessionsState.upsertSession]);

  const workspace = sessionsState.workspaces.find((candidate) => candidate.id === session?.workspaceId);
  const title = session === undefined ? 'Dirijen' : sessionTitle(session, thread.messages);
  const waitingCount =
    session === undefined
      ? 0
      : attention.pending.filter(
          (req) =>
            req.sessionId === session.id && (req.expiresAt === undefined || req.expiresAt > Date.now()),
        ).length;

  // Keep the browser tab title informative, including attention counts.
  useEffect(() => {
    if (typeof document === 'undefined') return;
    if (waitingCount > 0) {
      document.title = `(${waitingCount}) ${title} · Dirijen`;
    } else if (session !== undefined) {
      document.title = `${title} · Dirijen`;
    } else {
      document.title = 'Dirijen';
    }
  }, [session, title, waitingCount]);

  // Announce high-signal assistant and connection transitions for screen readers.
  const [liveAnnouncement, setLiveAnnouncement] = useState('');
  const prevStateRef = useRef<{
    sessionId: string | undefined;
    state: Session['state'] | undefined;
    waitingCount: number;
    connected: boolean;
  }>({
    sessionId: session?.id,
    state: session?.state,
    waitingCount,
    connected: status.connected,
  });

  useEffect(() => {
    const prev = prevStateRef.current;
    const sameSession = prev.sessionId === session?.id;
    let nextMessage = '';
    if (prev.connected !== status.connected) {
      nextMessage = status.connected ? 'Live connection restored.' : 'Live connection lost, reconnecting.';
    } else if (sameSession && prev.waitingCount === 0 && waitingCount > 0) {
      nextMessage =
        waitingCount === 1
          ? 'Action needed: 1 request waiting for your answer.'
          : `Action needed: ${waitingCount} requests waiting for your answer.`;
    } else if (sameSession && session !== undefined && prev.state !== session.state) {
      if ((prev.state === 'working' || prev.state === 'starting') && session.state === 'idle') {
        nextMessage = `Reply finished in ${title}.`;
      } else if (session.state === 'errored') {
        nextMessage = `Conversation ${title} ended with an error.`;
      }
    }
    prevStateRef.current = {
      sessionId: session?.id,
      state: session?.state,
      waitingCount,
      connected: status.connected,
    };
    if (nextMessage !== '') setLiveAnnouncement(nextMessage);
  }, [session, status.connected, title, waitingCount]);

  // Global keyboard shortcuts: Cmd/Ctrl+K searches chats, Cmd/Ctrl+B toggles the sidebar.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (!(event.metaKey || event.ctrlKey) || event.altKey) return;
      const key = event.key.toLowerCase();
      if (key === 'k' && !event.shiftKey) {
        event.preventDefault();
        setSessionsOpen(true);
        requestAnimationFrame(() => {
          window.dispatchEvent(new CustomEvent('dirijen:focus-search'));
        });
      } else if (key === 'b' && !event.shiftKey) {
        event.preventDefault();
        setSessionsOpen((open) => !open);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const recentFolders = useMemo(() => {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const candidate of [sessionsState.serverCwd, ...allSessions.map((s) => s.cwd)]) {
      if (!candidate || candidate.trim() === '' || seen.has(candidate)) continue;
      seen.add(candidate);
      out.push(candidate);
    }
    return out;
  }, [allSessions, sessionsState.serverCwd]);

  const rememberLayout = useCallback(
    (next: Record<string, number>) => {
      remember({ ...(layout ?? {}), ...next });
    },
    [layout, remember],
  );

  const openNewSession = useCallback(
    (tab: 'new' | 'resume' = 'new', cwd?: string, workspaceId?: string) => {
      setNewSessionDraft((prev) => ({
        nonce: prev.nonce + 1,
        tab,
        cwd,
        workspaceId,
      }));
      onSelect(null);
      if (compact) setSessionsOpen(false);
    },
    [compact, onSelect],
  );

  const archiveSession = useCallback(
    (target: Session) => {
      const nextArchived = target.archived !== true;
      void client
        .archive(target.id, { archived: nextArchived })
        .then((updated) => {
          sessionsState.upsertSession(updated);
          toast.push(nextArchived ? 'Archived — history kept.' : 'Restored to the active list.', 'success');
        })
        .catch((error: unknown) => {
          toast.push(refusalOf(error).message, 'destructive');
        });
    },
    [client, sessionsState.upsertSession, toast],
  );

  const moveSessionToWorkspace = useCallback(
    (sessionId: string, targetWorkspaceId: string) => {
      const targetSession = allSessions.find((candidate) => candidate.id === sessionId);
      const targetWs = sessionsState.workspaces.find((candidate) => candidate.id === targetWorkspaceId);
      if (!targetSession || !targetWs || targetSession.workspaceId === targetWs.id) return;

      sessionsState.upsertSession({ ...targetSession, workspaceId: targetWs.id });
      void client
        .setWorkspace(targetSession.id, { workspaceId: targetWs.id })
        .then((updated) => {
          sessionsState.upsertSession(updated);
          toast.push(`Moved “${sessionListTitle(updated)}” to “${targetWs.name}”.`, 'success');
        })
        .catch((error: unknown) => {
          sessionsState.upsertSession(targetSession);
          toast.push(refusalOf(error).message, 'destructive');
        });
    },
    [allSessions, client, sessionsState, toast],
  );

  const attentionSlot: AttentionSlot = {
    lookup: (requestId) => attention.byId(requestId),
    answer: (requestId, body) => attention.answer(requestId, body),
  };

  const sessionSync = useMemo(
    () => ({
      upsertSession: sessionsState.upsertSession,
      removeSession: sessionsState.removeSession,
      upsertWorkspace: sessionsState.upsertWorkspace,
    }),
    [sessionsState.removeSession, sessionsState.upsertSession, sessionsState.upsertWorkspace],
  );

  const onboarding = {
    adapters: sessionsState.adapters,
    sessions: sessionsState.sessions as Session[],
    workspaces: sessionsState.workspaces,
    serverCwd: sessionsState.serverCwd,
    recentFolders,
    refreshing: sessionsState.loading,
    onRefresh: sessionsState.refresh,
    draft: newSessionDraft,
    onSelectSession: onSelect,
    onWorkspaceCreated: (created: Workspace) => {
      sessionsState.upsertWorkspace(created);
    },
    onCreateWorktree: (target: Workspace) => setWorktreeTarget(target),
    onSessionCreated: (created: Session) => {
      forgetSessionTitle(created.id);
      sessionsState.upsertSession(created);
      void client
        .workspaces()
        .then((spaces) => {
          for (const space of spaces) sessionsState.upsertWorkspace(space);
        })
        .catch(() => {});
      onSelect(created.id);
      if (compact) setSessionsOpen(false);
    },
  };

  const effectiveDetailTab: InspectorTab = defaultInspectorPanelRegistry.resolveActiveId(
    detailTab,
    session !== undefined,
  );
  const activePanel: InspectorTab | null = detailOpen ? effectiveDetailTab : null;

  const toggleDetailTab = useCallback(
    (targetTab: InspectorTab): void => {
      if (detailOpen && effectiveDetailTab === targetTab) {
        setDetailOpen(false);
        setDetailMaximized(false);
        return;
      }
      // On medium screens (<1040px), close sidebar before opening wide split panels
      // so the main thread and inspector stay legible side-by-side.
      if (
        defaultInspectorPanelRegistry.isWide(targetTab) &&
        typeof window !== 'undefined' &&
        window.innerWidth < 1040
      ) {
        setSessionsOpen(false);
      }
      setDetailTab(targetTab);
      setDetailOpen(true);
    },
    [detailOpen, effectiveDetailTab],
  );

  const toggleSessions = useCallback((): void => {
    setSessionsOpen((open) => {
      const next = !open;
      if (
        next &&
        detailOpen &&
        defaultInspectorPanelRegistry.isWide(effectiveDetailTab) &&
        typeof window !== 'undefined' &&
        window.innerWidth < 1040
      ) {
        setDetailOpen(false);
        setDetailMaximized(false);
      }
      return next;
    });
  }, [detailOpen, effectiveDetailTab]);

  const mainPane = (
    <Overridable
      id="thread.pane"
      fallback={() => (
        <ThreadPane
          session={session}
          title={title}
          messages={thread.messages}
          loading={thread.loading}
          hasOlder={thread.hasOlder}
          loadingOlder={thread.loadingOlder}
          onLoadOlder={thread.loadOlder}
          error={thread.error}
          status={status}
          waitingCount={waitingCount}
          compact={compact}
          hasSessions={sessionsState.sessions.length > 0}
          onboarding={onboarding}
          sessionsOpen={sessionsOpen}
          activePanel={activePanel}
          onToggleSessions={toggleSessions}
          onTogglePanel={toggleDetailTab}
          onDeleteSession={(target) => setDeleteTarget(target)}
        />
      )}
    />
  );

  const sidebar = (
    <Overridable
      id="shell.sidebar"
      fallback={() => (
        <SessionsSidebar
          sessions={sessionsState.sessions}
          archivedSessions={sessionsState.archivedSessions}
          workspaces={sessionsState.workspaces}
          pending={attention.pending}
          selectedId={selectedId}
          loading={sessionsState.loading}
          error={sessionsState.error}
          onSelect={(id) => onSelect(id)}
          onRefresh={sessionsState.refresh}
          onCreate={() => openNewSession('new')}
          onCreateInWorkspace={(cwd, workspaceId) => openNewSession('new', cwd, workspaceId)}
          onCreateWorkspace={() => setWorkspaceDialog({ open: true, workspace: null })}
          onEditWorkspace={(target) => setWorkspaceDialog({ open: true, workspace: target })}
          onCreateWorktree={(target) => setWorktreeTarget(target)}
          onOpenPolicy={() => setPolicyOpen(true)}
          onOpenPlugins={onOpenPlugins}
          onOpenGallery={onOpenGallery}
          onLogout={onLogout}
          onRenameSession={(target) => setRenameTarget(target)}
          onArchiveSession={archiveSession}
          onDeleteSession={(target) => setDeleteTarget(target)}
          onMoveSessionToWorkspace={moveSessionToWorkspace}
          onNavigated={compact ? () => setSessionsOpen(false) : undefined}
        />
      )}
    />
  );

  const detail = (
    <Overridable
      id="shell.inspector"
      fallback={() => (
        <DetailPanel
          session={session}
          workspace={workspace}
          messages={thread.messages}
          pending={attention.pending}
          open={detailOpen}
          tab={effectiveDetailTab}
          maximized={compact ? undefined : detailMaximized}
          onToggleMaximize={compact ? undefined : () => setDetailMaximized((prev) => !prev)}
          onClose={() => {
            setDetailOpen(false);
            setDetailMaximized(false);
          }}
          onOpenPolicy={() => setPolicyOpen(true)}
        />
      )}
    />
  );

  const wideDetail = defaultInspectorPanelRegistry.isWide(effectiveDetailTab);
  const showGroup = !compact && (sessionsOpen || detailOpen);
  const groupKey = `${sessionsOpen ? 's' : ''}-${detailOpen ? (wideDetail ? 'dw' : 'd') : ''}`;

  return (
    <SessionSyncProvider sync={sessionSync}>
      <AttentionSlotProvider slot={attentionSlot}>
        <a
          href="#main-content"
          className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-(--z-toast) focus:rounded-md focus:border focus:border-border focus:bg-background focus:px-3 focus:py-1.5 focus:text-ui-sm focus:font-medium focus:text-foreground focus:shadow-raised focus:outline-none"
        >
          Skip to main content
        </a>
        <output aria-live="polite" aria-atomic="true" className="sr-only">
          {liveAnnouncement}
        </output>
        <div
          data-slot="app-shell"
          className="fixed inset-x-0 top-(--app-viewport-top,0px) flex h-(--app-viewport-height,100dvh) w-full flex-col overflow-hidden bg-background pt-[env(safe-area-inset-top)] text-foreground"
        >
          <Slot id="shell.banner" context={{ session, workspace, compact, onOpenPlugins }} />
          <Overridable
            id="shell.layout"
            props={{ compact, sessionsOpen, detailOpen }}
            fallback={() =>
              compact ? (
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
                  <Sheet open={detailOpen} onOpenChange={setDetailOpen} side="right" aria-label="Inspector">
                    <div className="h-full min-h-0">{detail}</div>
                  </Sheet>
                </>
              ) : detailOpen && detailMaximized ? (
                <>
                  <div className="hidden">{mainPane}</div>
                  <div className="min-h-0 flex-1">{detail}</div>
                </>
              ) : showGroup ? (
                <Group
                  key={groupKey}
                  id="dirijen-shell"
                  orientation="horizontal"
                  className="min-h-0 flex-1"
                  defaultLayout={resolveGroupLayout(layout, sessionsOpen, detailOpen, wideDetail)}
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

                  <Panel id={PANEL_IDS.main} minSize="22" className="min-w-0">
                    {mainPane}
                  </Panel>

                  {detailOpen ? (
                    <>
                      <Separator className="w-px bg-border transition-colors hover:bg-ring/60 active:bg-ring" />
                      <Panel
                        id={PANEL_IDS.detail}
                        defaultSize={`${wideDetail ? DEFAULT_SIZES.wideDetail : DEFAULT_SIZES.detail}`}
                        minSize="20"
                        maxSize="72"
                        className="min-w-0"
                      >
                        {detail}
                      </Panel>
                    </>
                  ) : null}
                </Group>
              ) : (
                <div className="min-h-0 flex-1">{mainPane}</div>
              )
            }
          />
        </div>

        <WorkspaceDialog
          open={workspaceDialog.open}
          onOpenChange={(open) => setWorkspaceDialog((prev) => ({ ...prev, open }))}
          workspace={workspaceDialog.workspace}
          sessionCount={
            workspaceDialog.workspace
              ? allSessions.filter((s) => s.workspaceId === workspaceDialog.workspace?.id).length
              : 0
          }
          onSaved={(saved) => {
            sessionsState.upsertWorkspace(saved);
            sessionsState.refresh();
          }}
          onDeleted={(deletedId) => {
            sessionsState.removeWorkspace(deletedId);
            if (selectedId && allSessions.some((s) => s.id === selectedId && s.workspaceId === deletedId)) {
              onSelect(null);
            }
            sessionsState.refresh();
          }}
        />

        <WorktreeDialog
          open={worktreeTarget !== null}
          onOpenChange={(open) => {
            if (!open) setWorktreeTarget(null);
          }}
          workspace={worktreeTarget}
          candidateFolders={
            worktreeTarget
              ? allSessions.filter((s) => s.workspaceId === worktreeTarget.id).map((s) => s.cwd)
              : []
          }
          onCreated={(updatedWorkspace, subworkspace) => {
            sessionsState.upsertWorkspace(updatedWorkspace);
            sessionsState.refresh();
            openNewSession('new', subworkspace.cwd, updatedWorkspace.id);
          }}
        />

        {renameTarget === null ? null : (
          <RenameDialog
            client={client}
            session={renameTarget}
            open={true}
            onOpenChange={(open) => {
              if (!open) setRenameTarget(null);
            }}
            onRenamed={(updated) => {
              sessionsState.upsertSession(updated);
              toast.push(`Renamed to “${updated.title ?? ''}”.`, 'success');
            }}
          />
        )}

        {deleteTarget === null ? null : (
          <DeleteSessionDialog
            client={client}
            session={deleteTarget}
            open={true}
            onOpenChange={(open) => {
              if (!open) setDeleteTarget(null);
            }}
            onDeleted={(deletedId) => {
              forgetSessionTitle(deletedId);
              sessionsState.removeSession(deletedId);
              toast.push('Conversation deleted.', 'success');
              if (selectedId === deletedId) onSelect(null);
            }}
          />
        )}

        <PolicyDialog open={policyOpen} onOpenChange={setPolicyOpen} sessionId={session?.id} />
        <SelectionMentionAction />
      </AttentionSlotProvider>
    </SessionSyncProvider>
  );
}
