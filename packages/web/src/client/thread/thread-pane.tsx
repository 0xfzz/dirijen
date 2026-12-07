import type { AdapterSummary, AttentionRequest, PaneTemplateId, Session } from '@dirijen/web-sdk';
import { useKeyboardCollapseViewport } from '@dirijen/web-sdk/client/hooks/use-keyboard-collapse-viewport';
import { Overridable, Slot } from '@dirijen/web-sdk/ui';
import { type ComponentType, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Composer } from '../composer/composer.tsx';
import { useApp } from '../hooks/app-context.tsx';
import type { EventHubStatus } from '../hooks/event-hub.ts';
import type { RightPanelId } from '../panels/panel-pins.ts';
import { sessionIsBusy, sessionListTitle, sessionTitle } from '../sidebar/session-title.ts';
import { OnboardingState } from './onboarding-state.tsx';
import { type PaneLayoutRendererProps, PaneResizableGrid } from './pane-grid.tsx';
import { EmptyPaneSlot, FilledDropCell, type GridSlotEntry } from './pane-slot-cell.tsx';
import {
  clampMobilePage,
  mobilePageCount,
  mobilePageForIndex,
  resolveEffectiveTemplate,
  visibleMobileSlice,
} from './panes.ts';
import { type PaneThreadSnapshot, SessionPane } from './session-pane.tsx';
import { type SplitCandidate, ThreadHeader } from './thread-header.tsx';
import { ComposerTargetStrip, WorkspacePaneBar, type WorkspacePaneSummary } from './workspace-pane-bar.tsx';

export type { GridSlotEntry, PaneLayoutRendererProps };

interface ThreadPaneProps {
  paneSessions: readonly Session[];
  gridSlots?: readonly (Session | null)[] | undefined;
  activeSession: Session | undefined;
  adapters: readonly AdapterSummary[];
  allSessions: readonly Session[];
  attentionPending: readonly AttentionRequest[];
  status: EventHubStatus;
  compact?: boolean;
  hasSessions: boolean;
  template?: PaneTemplateId | undefined;
  sizes?: Readonly<Record<string, number>> | undefined;
  maximizedSessionId?: string | null | undefined;
  /** Swappable split-pane grid engine; defaults to `PaneResizableGrid`. */
  layoutRenderer?: ComponentType<PaneLayoutRendererProps> | undefined;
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
  savedPaneName?: string | undefined;
  onSaveAsPane?: (() => void) | undefined;
  onEditPaneSetup?: (() => void) | undefined;
  onCreateNamedPane?: (() => void) | undefined;
  onAssignSlotSession?: ((slotIndex: number, sessionId: string) => void) | undefined;
  onClearSlot?: ((slotIndex: number) => void) | undefined;
  onChangeTemplate?: ((template: PaneTemplateId) => void) | undefined;
  onChangeSizes?: ((sizes: Record<string, number>) => void) | undefined;
  onResetSizes?: (() => void) | undefined;
  onToggleMaximizePane?: ((sessionId: string) => void) | undefined;
  onToggleSessions?: (() => void) | undefined;
  onTogglePanel?: ((panel: RightPanelId) => void) | undefined;
  onDeleteSession?: ((session: Session) => void) | undefined;
  onFocusPane: (sessionId: string) => void;
  onClosePane: (sessionId: string) => void;
  onOpenInPane: (sessionId: string) => void;
  onCollapsePanes: () => void;
  onActiveSnapshotChange?: ((snapshot: PaneThreadSnapshot | null) => void) | undefined;
}

function countPendingForSession(
  pending: readonly AttentionRequest[],
  sessionId: string,
  now: number,
): number {
  let count = 0;
  for (const req of pending) {
    if (req.sessionId === sessionId && (req.expiresAt === undefined || req.expiresAt > now)) {
      count += 1;
    }
  }
  return count;
}

/**
 * The main workspace area: displays up to 4 resizable conversation or empty slots
 * (2 per swipeable page on mobile, or 1 fullscreen) above one single shared composer
 * bound to the currently focused pane.
 */
export function ThreadPane({
  paneSessions,
  gridSlots,
  activeSession,
  adapters,
  allSessions,
  attentionPending,
  status,
  compact = false,
  hasSessions,
  template,
  sizes,
  maximizedSessionId = null,
  layoutRenderer: LayoutRenderer = PaneResizableGrid,
  onboarding,
  sessionsOpen = false,
  activePanel = null,
  savedPaneName,
  onSaveAsPane,
  onEditPaneSetup,
  onCreateNamedPane,
  onAssignSlotSession,
  onClearSlot,
  onChangeTemplate,
  onChangeSizes,
  onResetSizes,
  onToggleMaximizePane,
  onToggleSessions,
  onTogglePanel,
  onDeleteSession,
  onFocusPane,
  onClosePane,
  onOpenInPane,
  onCollapsePanes,
  onActiveSnapshotChange,
}: ThreadPaneProps) {
  const { client } = useApp();
  const [snapshotsBySession, setSnapshotsBySession] = useState<Readonly<Record<string, PaneThreadSnapshot>>>(
    {},
  );
  const [resetNonce, setResetNonce] = useState(0);
  const [mobilePage, setMobilePage] = useState(0);
  const [composerFocused, setComposerFocused] = useState(false);
  const touchStartRef = useRef<{ x: number; y: number; time: number } | null>(null);
  const lastActiveIdRef = useRef<string | undefined>(activeSession?.id);

  const normalizedCells = useMemo<GridSlotEntry[]>(() => {
    if (gridSlots && gridSlots.length > 0) {
      return gridSlots.map((sess, idx) => ({ slotIndex: idx, session: sess }));
    }
    return paneSessions.map((sess, idx) => ({ slotIndex: idx, session: sess }));
  }, [gridSlots, paneSessions]);

  const isGridView = normalizedCells.length > 1 || savedPaneName !== undefined;
  const effectiveTemplate = resolveEffectiveTemplate(normalizedCells.length, template);
  const maximizedSession =
    isGridView && maximizedSessionId
      ? paneSessions.find((candidate) => candidate.id === maximizedSessionId)
      : undefined;

  const keyboardCollapsed = useKeyboardCollapseViewport({
    enabled: compact && isGridView && maximizedSession === undefined && activeSession !== undefined,
    focused: composerFocused,
  });

  // Sync mobile page when focus shifts explicitly to a session on another 2-pane page.
  useEffect(() => {
    const nextId = activeSession?.id;
    if (nextId === lastActiveIdRef.current) return;
    lastActiveIdRef.current = nextId;
    if (!compact || nextId === undefined) return;
    const idx = normalizedCells.findIndex((c) => c.session?.id === nextId);
    if (idx !== -1) {
      setMobilePage(mobilePageForIndex(idx));
    }
  }, [activeSession?.id, compact, normalizedCells]);

  const handleSnapshotChange = useCallback(
    (snapshot: PaneThreadSnapshot) => {
      setSnapshotsBySession((prev) => {
        const current = prev[snapshot.sessionId];
        if (
          current !== undefined &&
          current.messages === snapshot.messages &&
          current.title === snapshot.title &&
          current.busy === snapshot.busy
        ) {
          return prev;
        }
        return { ...prev, [snapshot.sessionId]: snapshot };
      });
      if (snapshot.sessionId === activeSession?.id) {
        onActiveSnapshotChange?.(snapshot);
      }
    },
    [activeSession?.id, onActiveSnapshotChange],
  );

  const handleLayoutUserChange = useCallback(
    (partial: Record<string, number>) => {
      if (onChangeSizes === undefined) return;
      onChangeSizes({ ...(sizes ?? {}), ...partial });
    },
    [onChangeSizes, sizes],
  );

  const handleResetSizes = useCallback(() => {
    setResetNonce((n) => n + 1);
    onResetSizes?.();
  }, [onResetSizes]);

  const openIdSet = useMemo(() => new Set(paneSessions.map((s) => s.id)), [paneSessions]);

  const splitCandidates = useMemo<SplitCandidate[]>(
    () =>
      allSessions
        .filter((candidate) => !openIdSet.has(candidate.id) && candidate.archived !== true)
        .map((candidate) => ({
          id: candidate.id,
          title: sessionListTitle(candidate),
          state: candidate.state,
          adapterId: candidate.adapterId,
        })),
    [allSessions, openIdSet],
  );

  if (normalizedCells.length === 0) {
    return (
      <main
        id="main-content"
        tabIndex={-1}
        aria-label="Workspace"
        className="@container/workspace flex h-full min-h-0 flex-col bg-background outline-none"
      >
        <div className="@container/thread flex min-h-0 flex-1 flex-col">
          <Overridable
            id="thread.header"
            props={{ session: undefined, title: hasSessions ? 'Dirijen' : 'Welcome', compact }}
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
        </div>
      </main>
    );
  }

  const now = Date.now();
  const mobilePages = mobilePageCount(normalizedCells.length);
  const safeMobilePage = clampMobilePage(mobilePage, normalizedCells.length);
  const keyboardFocusedPane = keyboardCollapsed && activeSession !== undefined;
  const activeSlotIndex =
    activeSession !== undefined
      ? Math.max(
          0,
          normalizedCells.findIndex((c) => c.session?.id === activeSession.id),
        )
      : 0;
  const visibleCells: readonly GridSlotEntry[] =
    maximizedSession !== undefined
      ? [{ slotIndex: 0, session: maximizedSession }]
      : keyboardFocusedPane && activeSession !== undefined
        ? [{ slotIndex: activeSlotIndex, session: activeSession }]
        : compact && isGridView
          ? visibleMobileSlice(normalizedCells, safeMobilePage)
          : normalizedCells;

  const activeSnapshot = activeSession ? snapshotsBySession[activeSession.id] : undefined;
  const activeMessages = activeSnapshot?.messages ?? [];
  const activeWaitingCount = activeSession
    ? countPendingForSession(attentionPending, activeSession.id, now)
    : 0;

  const paneSummaries: WorkspacePaneSummary[] = paneSessions.map((paneSession) => {
    const snap = snapshotsBySession[paneSession.id];
    return {
      session: paneSession,
      title: snap?.title ?? sessionTitle(paneSession, []),
      waitingCount: countPendingForSession(attentionPending, paneSession.id, now),
    };
  });

  const renderGridCell = (cell: GridSlotEntry, isFullscreenCell = false) => {
    if (cell.session === null) {
      return (
        <EmptyPaneSlot
          key={`empty-slot-${cell.slotIndex}`}
          slotIndex={cell.slotIndex}
          compact={compact}
          candidates={splitCandidates}
          onAssignSession={onAssignSlotSession}
        />
      );
    }

    const paneSession = cell.session;
    const isFocused = activeSession !== undefined && paneSession.id === activeSession.id;
    const paneAdapter = adapters.find((candidate) => candidate.id === paneSession.adapterId);
    const cellPane = (
      <SessionPane
        key={paneSession.id}
        session={paneSession}
        adapter={paneAdapter}
        status={status}
        waitingCount={countPendingForSession(attentionPending, paneSession.id, now)}
        compact={compact}
        multiPane={isGridView}
        isFocused={isFocused}
        isMaximized={isFullscreenCell}
        paneNumber={isGridView ? cell.slotIndex + 1 : undefined}
        sessionsOpen={sessionsOpen}
        activePanel={activePanel}
        onFocusPane={onFocusPane}
        onClosePane={
          isGridView
            ? () => {
                if (onClearSlot !== undefined) {
                  onClearSlot(cell.slotIndex);
                } else {
                  onClosePane(paneSession.id);
                }
              }
            : undefined
        }
        onToggleMaximizePane={
          isGridView && onToggleMaximizePane ? () => onToggleMaximizePane(paneSession.id) : undefined
        }
        onCreateNamedPane={!isGridView ? onCreateNamedPane : undefined}
        onSnapshotChange={handleSnapshotChange}
        onToggleSessions={() => onToggleSessions?.()}
        onTogglePanel={(panel) => onTogglePanel?.(panel)}
        onDeleteSession={(target) => onDeleteSession?.(target)}
        splitCandidates={isGridView ? undefined : splitCandidates}
        onSplitWithSession={isGridView ? undefined : onOpenInPane}
      />
    );

    if (!isGridView || onAssignSlotSession === undefined) return cellPane;
    return (
      <FilledDropCell key={paneSession.id} slotIndex={cell.slotIndex} onAssignSession={onAssignSlotSession}>
        {cellPane}
      </FilledDropCell>
    );
  };

  return (
    <main
      id="main-content"
      tabIndex={-1}
      aria-label="Workspace"
      className="@container/workspace flex h-full min-h-0 flex-col bg-background outline-none"
    >
      {isGridView ? (
        <WorkspacePaneBar
          panes={paneSummaries}
          activeId={activeSession?.id ?? null}
          slotCount={normalizedCells.length}
          template={effectiveTemplate}
          hasCustomSizes={sizes !== undefined && Object.keys(sizes).length > 0}
          maximizedSessionId={maximizedSession?.id ?? null}
          compact={compact}
          keyboardFocusMode={keyboardFocusedPane}
          mobilePage={safeMobilePage}
          mobilePages={mobilePages}
          sessionsOpen={sessionsOpen}
          activePanel={activePanel}
          activeWaitingCount={activeWaitingCount}
          addableSessions={splitCandidates}
          savedPaneName={savedPaneName}
          onSaveAsPane={onSaveAsPane}
          onEditPaneSetup={onEditPaneSetup}
          onChangeTemplate={onChangeTemplate}
          onResetSizes={handleResetSizes}
          onToggleMaximizePane={onToggleMaximizePane}
          onMobilePageChange={setMobilePage}
          onToggleSessions={() => onToggleSessions?.()}
          onFocusPane={onFocusPane}
          onClosePane={onClosePane}
          onAddPane={onOpenInPane}
          onCollapsePanes={onCollapsePanes}
          onTogglePanel={(panel) => onTogglePanel?.(panel)}
        />
      ) : null}

      <div
        data-ui="pane-grid"
        data-pane-template={
          maximizedSession !== undefined
            ? 'fullscreen'
            : keyboardFocusedPane
              ? 'mobile-keyboard'
              : compact && isGridView
                ? 'mobile-2'
                : effectiveTemplate
        }
        data-pane-count={normalizedCells.length}
        data-visible-panes={visibleCells.length}
        data-mobile-page={compact && mobilePages > 1 ? safeMobilePage : undefined}
        onTouchStart={(event) => {
          if (
            !compact ||
            mobilePages <= 1 ||
            maximizedSession !== undefined ||
            keyboardFocusedPane ||
            event.touches.length !== 1
          ) {
            return;
          }
          const touch = event.touches[0];
          if (touch) {
            touchStartRef.current = { x: touch.clientX, y: touch.clientY, time: Date.now() };
          }
        }}
        onTouchEnd={(event) => {
          const start = touchStartRef.current;
          touchStartRef.current = null;
          if (!start || !compact || mobilePages <= 1 || maximizedSession !== undefined || keyboardFocusedPane)
            return;
          const touch = event.changedTouches[0];
          if (!touch) return;
          const dx = touch.clientX - start.x;
          const dy = touch.clientY - start.y;
          if (Math.abs(dx) >= 48 && Math.abs(dx) > Math.abs(dy) * 1.4 && Date.now() - start.time < 700) {
            if (dx < 0 && safeMobilePage < mobilePages - 1) {
              setMobilePage(safeMobilePage + 1);
            } else if (dx > 0 && safeMobilePage > 0) {
              setMobilePage(safeMobilePage - 1);
            }
          }
        }}
        className="flex min-h-0 flex-1 flex-col overflow-hidden"
      >
        {maximizedSession !== undefined ? (
          <div data-ui="pane-fullscreen" className="flex min-h-0 flex-1 flex-col">
            {renderGridCell({ slotIndex: 0, session: maximizedSession }, true)}
          </div>
        ) : (
          <LayoutRenderer
            cells={visibleCells}
            template={effectiveTemplate}
            compact={compact}
            sizes={sizes}
            resetNonce={resetNonce}
            onLayoutUserChange={handleLayoutUserChange}
            renderCell={(cell) => renderGridCell(cell, false)}
          />
        )}
      </div>

      <div
        className="@container/thread shrink-0 bg-background"
        onFocusCapture={() => setComposerFocused(true)}
        onBlurCapture={(event) => {
          const next = event.relatedTarget as Node | null;
          if (next && event.currentTarget.contains(next)) return;
          setComposerFocused(false);
        }}
      >
        {activeSession !== undefined ? (
          <>
            <ComposerTargetStrip
              panes={paneSummaries}
              activeId={activeSession.id}
              onSelectTarget={onFocusPane}
            />
            <Composer
              key={`composer:${activeSession.id}`}
              client={client}
              sessionId={activeSession.id}
              session={activeSession}
              messages={activeMessages}
              busy={sessionIsBusy(activeSession.state)}
            />
          </>
        ) : null}
      </div>
    </main>
  );
}
