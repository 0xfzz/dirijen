import type { AdapterSummary, AttentionRequest, PaneTemplateId, Session } from '@dirijen/web-sdk';
import { PaneGridCapabilityToken } from '@dirijen/web-sdk/client';
import { useKeyboardCollapseViewport } from '@dirijen/web-sdk/client/hooks/use-keyboard-collapse-viewport';
import {
  Alert,
  AlertDescription,
  Button,
  Overridable,
  ScopeProvider,
  Slot,
  useProvideScopedCapability,
  useToast,
} from '@dirijen/web-sdk/ui';
import { type ComponentType, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Composer } from '../composer/composer.tsx';
import { useApp, useSessionSync } from '../hooks/app-context.tsx';
import type { EventHubStatus } from '../hooks/event-hub.ts';
import { sessionNeedsWarmup } from '../hooks/use-sessions.ts';
import { appendOptimisticUserMessage } from '../hooks/use-thread.ts';
import { paneSwipeModeSignal } from '../lib/shell-signals.ts';
import type { RightPanelId } from '../panels/panel-pins.ts';
import { sessionIsBusy, sessionTitle } from '../sidebar/session-title.ts';
import { type OnboardingProps, OnboardingState } from './onboarding-state.tsx';
import { type PaneActions, PaneActionsProvider } from './pane-actions-context.tsx';
import { type PaneLayoutRendererProps, PaneResizableGrid } from './pane-grid.tsx';
import { EmptyPaneSlot, FilledDropCell, type GridSlotEntry } from './pane-slot-cell.tsx';
import { loadPaneSwipeMode, type PaneSwipeMode, savePaneSwipeMode } from './pane-swipe-intent.ts';
import {
  clampMobilePage,
  mobilePageCount,
  mobilePageForIndex,
  mobileVisiblePaneLimit,
  resolveEffectiveTemplate,
  visibleMobileSlice,
} from './panes.ts';
import { type PaneThreadSnapshot, SessionPane } from './session-pane.tsx';
import { buildSplitCandidates } from './split-candidates.ts';
import { type SplitCandidate, ThreadHeader } from './thread-header.tsx';
import { type PaneSwipeVariant, usePaneSwipe } from './use-pane-swipe.ts';
import { ComposerTargetStrip, WorkspacePaneBar, type WorkspacePaneSummary } from './workspace-pane-bar.tsx';

export type { GridSlotEntry, PaneActions, PaneLayoutRendererProps };

export interface ThreadPaneViewState {
  readonly paneSessions: readonly Session[];
  readonly gridSlots?: readonly (Session | null)[] | undefined;
  readonly activeSession: Session | undefined;
  readonly template?: PaneTemplateId | undefined;
  readonly sizes?: Readonly<Record<string, number>> | undefined;
  readonly maximizedSessionId?: string | null | undefined;
  readonly savedPaneName?: string | undefined;
}

export interface ThreadPaneShellState {
  readonly adapters: readonly AdapterSummary[];
  readonly allSessions: readonly Session[];
  readonly attentionPending: readonly AttentionRequest[];
  readonly status: EventHubStatus;
  readonly compact?: boolean;
  readonly hasSessions: boolean;
  readonly sessionsOpen?: boolean;
  readonly activePanel?: RightPanelId | null | undefined;
}

interface ThreadPaneProps {
  readonly paneState: ThreadPaneViewState;
  readonly shellState: ThreadPaneShellState;
  readonly onboarding: OnboardingProps;
  readonly actions: PaneActions;
  /** Swappable split-pane grid engine; defaults to `PaneResizableGrid`. */
  readonly layoutRenderer?: ComponentType<PaneLayoutRendererProps> | undefined;
  readonly onActiveSnapshotChange?: ((snapshot: PaneThreadSnapshot | null) => void) | undefined;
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
  paneState,
  shellState,
  onboarding,
  actions,
  layoutRenderer: LayoutRenderer = PaneResizableGrid,
  onActiveSnapshotChange,
}: ThreadPaneProps) {
  const {
    paneSessions,
    gridSlots,
    activeSession,
    template,
    sizes,
    maximizedSessionId = null,
    savedPaneName,
  } = paneState;
  const {
    adapters,
    allSessions,
    attentionPending,
    status,
    compact = false,
    hasSessions,
    sessionsOpen = false,
    activePanel = null,
  } = shellState;
  const {
    onAssignSlotSession,
    onChangeSizes,
    onResetSizes,
    onFocusPane,
    onSelectSession,
    onToggleMaximizePane,
  } = actions;

  const { client, events } = useApp();
  const { upsertSession } = useSessionSync();
  const toast = useToast();
  const [snapshotsBySession, setSnapshotsBySession] = useState<Readonly<Record<string, PaneThreadSnapshot>>>(
    {},
  );
  const [resetNonce, setResetNonce] = useState(0);
  const [mobilePage, setMobilePage] = useState(0);
  const [swipeMode, setSwipeMode] = useState<PaneSwipeMode>(() => loadPaneSwipeMode());
  const [swipeAnimDir, setSwipeAnimDir] = useState<'prev' | 'next' | null>(null);
  const [composerFocused, setComposerFocused] = useState(false);
  const [authDrift, setAuthDrift] = useState<{ fromLabel: string; toLabel: string } | null>(null);
  const lastActiveIdRef = useRef<string | undefined>(activeSession?.id);
  const lastSyncedMobilePageRef = useRef<number | null>(null);
  const preparedIdsRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    if (!activeSession) return;
    if (activeSession.state !== 'idle' && activeSession.state !== 'unknown') return;
    // Levels are learnable only when the harness declares effort but no
    // static set: a declared set renders from the declaration, and a harness
    // without configurable effort has nothing to teach. While the adapter
    // list is still loading this reads false and the effect simply re-runs
    // when it lands (the prepared-set guard below is only marked on a warm).
    const adapter = adapters.find((candidate) => candidate.id === activeSession.adapterId);
    const effortLearnable =
      adapter !== undefined &&
      adapter.capabilities.effort !== false &&
      (adapter.effort?.levels.length ?? 0) === 0;
    if (!sessionNeedsWarmup(activeSession, effortLearnable) || preparedIdsRef.current.has(activeSession.id)) {
      return;
    }
    preparedIdsRef.current.add(activeSession.id);
    void client.prepareSession(activeSession.id, { warmup: true }).catch(() => {});
  }, [activeSession, adapters, client]);

  useEffect(() => {
    const snap = activeSession?.authSnapshot;
    const adapterId = activeSession?.adapterId;
    if (!snap || !adapterId) {
      setAuthDrift(null);
      return;
    }
    let cancelled = false;
    const formatIdentity = (id: { mode: string; account?: string; provider?: string }) =>
      id.account ?? id.provider ?? id.mode;
    void client
      .adapter(adapterId)
      .then((info) => {
        if (cancelled) return;
        const auth = info.probe?.installed ? info.probe.auth : undefined;
        if (auth?.state !== 'authenticated') {
          setAuthDrift(null);
          return;
        }
        const changed =
          auth.mode !== snap.mode ||
          (auth.account ?? '') !== (snap.account ?? '') ||
          (auth.provider ?? '') !== (snap.provider ?? '');
        setAuthDrift(changed ? { fromLabel: formatIdentity(snap), toLabel: formatIdentity(auth) } : null);
      })
      .catch(() => {
        if (!cancelled) setAuthDrift(null);
      });
    return () => {
      cancelled = true;
    };
  }, [activeSession?.adapterId, activeSession?.authSnapshot, client]);

  const paneScopeValue = useMemo(
    () => ({
      ...actions,
      status,
      compact,
      sessionsOpen,
      activePanel,
    }),
    [actions, activePanel, compact, sessionsOpen, status],
  );

  const paneGridCapability = useMemo(
    () => ({
      focusSlot: (slotOrSessionId: number | string) => {
        if (typeof slotOrSessionId === 'number') {
          const targetSession = paneSessions[slotOrSessionId];
          if (targetSession !== undefined) onFocusPane(targetSession.id);
        } else {
          onFocusPane(slotOrSessionId);
        }
      },
    }),
    [onFocusPane, paneSessions],
  );

  useProvideScopedCapability(PaneGridCapabilityToken, paneGridCapability, {
    sessionId: activeSession?.id,
    workspaceId: activeSession?.workspaceId,
    surface: 'pane-grid',
  });

  const normalizedCells = useMemo<GridSlotEntry[]>(() => {
    if (gridSlots && gridSlots.length > 0) {
      return gridSlots.map((sess, idx) => ({ slotIndex: idx, session: sess }));
    }
    return paneSessions.map((sess, idx) => ({ slotIndex: idx, session: sess }));
  }, [gridSlots, paneSessions]);

  const isGridView = normalizedCells.length > 1 || savedPaneName !== undefined;
  const effectiveTemplate = resolveEffectiveTemplate(normalizedCells.length, template, compact);
  const mobilePerPage = mobileVisiblePaneLimit(effectiveTemplate);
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
    if (maximizedSession === undefined || onToggleMaximizePane === undefined) return;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      onToggleMaximizePane(maximizedSession.id);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [maximizedSession, onToggleMaximizePane]);

  useEffect(() => {
    const nextId = activeSession?.id;
    if (nextId === lastActiveIdRef.current) return;
    lastActiveIdRef.current = nextId;
    if (!compact || nextId === undefined) return;
    const idx = normalizedCells.findIndex((c) => c.session?.id === nextId);
    if (idx !== -1) {
      setMobilePage(mobilePageForIndex(idx, mobilePerPage));
    }
  }, [activeSession?.id, compact, mobilePerPage, normalizedCells]);

  const handleSnapshotChange = useCallback(
    (snapshot: PaneThreadSnapshot) => {
      setSnapshotsBySession((prev) => {
        const current = prev[snapshot.sessionId];
        if (current !== undefined && current.title === snapshot.title && current.busy === snapshot.busy) {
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

  const handleChangeSwipeMode = useCallback((mode: PaneSwipeMode) => {
    setSwipeMode(mode);
    savePaneSwipeMode(mode);
  }, []);

  useEffect(() => {
    // Another surface changed the mode (settings dialog): re-read the stored value.
    return paneSwipeModeSignal.subscribe(() => {
      setSwipeMode(loadPaneSwipeMode());
    });
  }, []);

  const mobilePagesForHooks = mobilePageCount(normalizedCells.length, mobilePerPage);
  const safeMobilePageForHooks = clampMobilePage(mobilePage, normalizedCells.length, mobilePerPage);

  // A swipe or pager change reveals a different page; bind the shared
  // workspace (header, actions, composer) to the first session now visible.
  // Only react when the page actually changes — active-session changes already
  // sync the page above, and focusing the first session from a stale page would
  // ping-pong focus during keyboard collapse views.
  useEffect(() => {
    if (!compact || !isGridView) return;
    const previousPage = lastSyncedMobilePageRef.current;
    lastSyncedMobilePageRef.current = safeMobilePageForHooks;
    if (previousPage === null || previousPage === safeMobilePageForHooks) return;
    if (keyboardCollapsed && activeSession !== undefined) return;
    const pageSessions = visibleMobileSlice(normalizedCells, safeMobilePageForHooks, mobilePerPage)
      .map((cell) => cell.session)
      .filter((candidate): candidate is Session => candidate !== null && candidate !== undefined);
    if (pageSessions.length === 0) return;
    if (activeSession !== undefined && pageSessions.some((candidate) => candidate.id === activeSession.id)) {
      return;
    }
    const first = pageSessions[0];
    if (first !== undefined) onFocusPane(first.id);
  }, [
    activeSession,
    compact,
    isGridView,
    keyboardCollapsed,
    mobilePerPage,
    normalizedCells,
    onFocusPane,
    safeMobilePageForHooks,
  ]);

  const canSwipeMobile =
    compact &&
    mobilePagesForHooks > 1 &&
    maximizedSession === undefined &&
    !(keyboardCollapsed && activeSession !== undefined);

  const handleMobileSwipe = useCallback(
    (direction: 'prev' | 'next', variant: PaneSwipeVariant) => {
      const prevPage = safeMobilePageForHooks;
      const nextPage =
        direction === 'next' ? Math.min(mobilePagesForHooks - 1, prevPage + 1) : Math.max(0, prevPage - 1);
      if (nextPage === prevPage) return;
      setMobilePage(nextPage);
      setSwipeAnimDir(direction);
      if (variant === 'body') {
        toast.push(`Pane page ${nextPage + 1} of ${mobilePagesForHooks}`, 'info', {
          label: 'Undo',
          onClick: () => setMobilePage(prevPage),
        });
      }
    },
    [mobilePagesForHooks, safeMobilePageForHooks, toast],
  );

  const barSwipeHandlers = usePaneSwipe({
    enabled: canSwipeMobile && swipeMode !== 'off',
    variant: 'bar',
    canPrev: safeMobilePageForHooks > 0,
    canNext: safeMobilePageForHooks < mobilePagesForHooks - 1,
    onSwipe: handleMobileSwipe,
  });

  const bodySwipeHandlers = usePaneSwipe({
    enabled: canSwipeMobile && swipeMode === 'anywhere' && !composerFocused,
    variant: 'body',
    canPrev: safeMobilePageForHooks > 0,
    canNext: safeMobilePageForHooks < mobilePagesForHooks - 1,
    onSwipe: handleMobileSwipe,
  });

  const openIdSet = useMemo(() => new Set(paneSessions.map((s) => s.id)), [paneSessions]);

  const splitCandidates = useMemo<SplitCandidate[]>(
    () => buildSplitCandidates(allSessions, openIdSet),
    [allSessions, openIdSet],
  );

  if (normalizedCells.length === 0) {
    return (
      <PaneActionsProvider value={paneScopeValue}>
        <main
          id="main-content"
          tabIndex={-1}
          aria-label="Workspace"
          className="@container/workspace flex h-full min-h-0 flex-col bg-background outline-none"
        >
          <div data-thread-container="" className="@container/thread flex min-h-0 flex-1 flex-col">
            <Overridable
              id="thread.header"
              props={{ session: undefined, title: hasSessions ? 'Dirijen' : 'Welcome', compact }}
              fallback={() => (
                <ThreadHeader session={undefined} title={hasSessions ? 'Dirijen' : 'Welcome'} />
              )}
            />
            <Slot id="thread.empty" context={{ hasSessions }} />
            <div className="flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain">
              <div className="my-auto w-full">
                <Overridable id="app.onboarding" fallback={() => <OnboardingState {...onboarding} />} />
              </div>
            </div>
          </div>
        </main>
      </PaneActionsProvider>
    );
  }

  const now = Date.now();
  const mobilePages = mobilePageCount(normalizedCells.length, mobilePerPage);
  const safeMobilePage = clampMobilePage(mobilePage, normalizedCells.length, mobilePerPage);
  const keyboardFocusedPane = keyboardCollapsed && activeSession !== undefined;
  const activeSlotIndex =
    activeSession !== undefined
      ? Math.max(
          0,
          normalizedCells.findIndex((c) => c.session?.id === activeSession.id),
        )
      : 0;
  const maximizedSlotIndex =
    maximizedSession !== undefined
      ? Math.max(
          0,
          normalizedCells.findIndex((c) => c.session?.id === maximizedSession.id),
        )
      : 0;
  const visibleCells: readonly GridSlotEntry[] =
    maximizedSession !== undefined
      ? [{ slotIndex: maximizedSlotIndex, session: maximizedSession }]
      : keyboardFocusedPane && activeSession !== undefined
        ? [{ slotIndex: activeSlotIndex, session: activeSession }]
        : compact && isGridView
          ? visibleMobileSlice(normalizedCells, safeMobilePage, mobilePerPage)
          : normalizedCells;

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
        <ScopeProvider
          key={`empty-slot-${cell.slotIndex}`}
          value={{ paneSlotIndex: cell.slotIndex, surface: 'pane-slot' }}
        >
          <EmptyPaneSlot
            slotIndex={cell.slotIndex}
            compact={compact}
            candidates={splitCandidates}
            onAssignSession={onAssignSlotSession}
          />
        </ScopeProvider>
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
        waitingCount={countPendingForSession(attentionPending, paneSession.id, now)}
        multiPane={isGridView}
        isFocused={isFocused}
        isMaximized={isFullscreenCell}
        paneNumber={isGridView ? cell.slotIndex + 1 : undefined}
        slotIndex={cell.slotIndex}
        hideHeader={compact && isGridView && visibleCells.length === 1 && !isFullscreenCell}
        splitCandidates={isGridView ? undefined : splitCandidates}
        onSnapshotChange={handleSnapshotChange}
      />
    );

    const scopedCell = (
      <ScopeProvider
        key={paneSession.id}
        value={{
          workspaceId: paneSession.workspaceId,
          paneSlotIndex: cell.slotIndex,
          sessionId: paneSession.id,
          surface: 'pane-slot',
        }}
      >
        {cellPane}
      </ScopeProvider>
    );

    if (!isGridView || onAssignSlotSession === undefined) return scopedCell;
    return (
      <FilledDropCell key={paneSession.id} slotIndex={cell.slotIndex} onAssignSession={onAssignSlotSession}>
        {scopedCell}
      </FilledDropCell>
    );
  };

  return (
    <PaneActionsProvider value={paneScopeValue}>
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
            keyboardFocusMode={keyboardFocusedPane}
            mobilePage={safeMobilePage}
            mobilePages={mobilePages}
            activeWaitingCount={activeWaitingCount}
            addableSessions={splitCandidates}
            savedPaneName={savedPaneName}
            swipeMode={swipeMode}
            barSwipeHandlers={barSwipeHandlers}
            onResetSizes={handleResetSizes}
            onMobilePageChange={setMobilePage}
            onChangeSwipeMode={handleChangeSwipeMode}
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
                  ? effectiveTemplate === 'rows-2'
                    ? 'rows-2'
                    : 'mobile-1'
                  : effectiveTemplate
          }
          data-pane-count={normalizedCells.length}
          data-visible-panes={visibleCells.length}
          data-mobile-page={compact && mobilePages > 1 ? safeMobilePage : undefined}
          data-swipe-mode={compact && isGridView ? swipeMode : undefined}
          data-swipe-transition={swipeAnimDir ?? undefined}
          onAnimationEnd={() => {
            if (swipeAnimDir !== null) setSwipeAnimDir(null);
          }}
          {...(swipeMode === 'anywhere' ? bodySwipeHandlers : undefined)}
          className="flex min-h-0 flex-1 flex-col overflow-hidden overscroll-x-contain touch-pan-y"
        >
          {maximizedSession !== undefined ? (
            <div data-ui="pane-fullscreen" className="flex min-h-0 flex-1 flex-col">
              {renderGridCell({ slotIndex: maximizedSlotIndex, session: maximizedSession }, true)}
            </div>
          ) : (
            <LayoutRenderer
              cells={visibleCells}
              template={effectiveTemplate}
              compact={compact}
              sizes={sizes}
              resetNonce={resetNonce}
              onLayoutUserChange={handleLayoutUserChange}
              onResetSizes={handleResetSizes}
              renderCell={(cell) => renderGridCell(cell, false)}
            />
          )}
        </div>

        <div
          data-thread-container=""
          className="@container/thread shrink-0 bg-background"
          onFocusCapture={() => setComposerFocused(true)}
          onBlurCapture={(event) => {
            const next = event.relatedTarget as Node | null;
            if (next && event.currentTarget.contains(next)) return;
            setComposerFocused(false);
          }}
        >
          {activeSession !== undefined ? (
            <ScopeProvider
              value={{
                workspaceId: activeSession.workspaceId,
                sessionId: activeSession.id,
                surface: 'composer',
                targetId: `composer:${activeSession.id}`,
              }}
            >
              {authDrift ? (
                <div className="px-4 max-compact:px-3">
                  <Alert
                    variant="warning"
                    className="mx-auto mb-1.5 flex w-full max-w-[var(--chat-content-max-width)] flex-wrap items-center justify-between gap-2 px-3 py-1.5 text-ui-xs"
                  >
                    <AlertDescription className="text-ui-xs text-foreground">
                      Account changed ({authDrift.fromLabel} → {authDrift.toLabel}). Resume may fail under the
                      active credentials.
                    </AlertDescription>
                    <Button
                      type="button"
                      variant="outline"
                      size="xs"
                      onClick={() => {
                        void client
                          .createSession({
                            adapterId: activeSession.adapterId,
                            cwd: activeSession.cwd,
                            workspaceId: activeSession.workspaceId,
                          })
                          .then((created) => {
                            upsertSession(created);
                            if (onSelectSession !== undefined) onSelectSession(created.id);
                            else onFocusPane(created.id);
                            setAuthDrift(null);
                          })
                          .catch((err: unknown) => {
                            toast.push(
                              err instanceof Error ? err.message : 'Failed to create new session',
                              'destructive',
                            );
                          });
                      }}
                    >
                      Start New Session
                    </Button>
                  </Alert>
                </div>
              ) : null}
              <Composer
                key={`composer:${activeSession.id}`}
                client={client}
                sessionId={activeSession.id}
                session={activeSession}
                busy={sessionIsBusy(activeSession.state)}
                onOptimisticSubmit={(sid, text, attachments, clientRequestId, meta) => {
                  const optimistic = appendOptimisticUserMessage(
                    events,
                    sid,
                    text,
                    attachments.map((a) => ({ id: a.id, name: a.name, mediaType: a.mediaType })),
                    clientRequestId,
                    meta,
                  );
                  return optimistic === null ? null : () => optimistic.discard();
                }}
                topTray={
                  paneSummaries.length > 1 && (!compact || keyboardFocusedPane) ? (
                    <ComposerTargetStrip
                      panes={paneSummaries}
                      activeId={activeSession.id}
                      compact={compact}
                      onSelectTarget={onFocusPane}
                    />
                  ) : undefined
                }
              />
            </ScopeProvider>
          ) : null}
        </div>
      </main>
    </PaneActionsProvider>
  );
}
