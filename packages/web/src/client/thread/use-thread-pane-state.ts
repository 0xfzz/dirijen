import type { AdapterSummary, AttentionRequest, PaneTemplateId, Session } from '@dirijen/web-sdk';
import { PaneGridCapabilityToken } from '@dirijen/web-sdk/client';
import { useKeyboardCollapseViewport } from '@dirijen/web-sdk/client/hooks/use-keyboard-collapse-viewport';
import { useProvideScopedCapability, useToast } from '@dirijen/web-sdk/ui';
import { type ComponentType, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useApp, useSessionSync } from '../hooks/app-context.tsx';
import type { EventHubStatus } from '../hooks/event-hub.ts';
import { sessionNeedsWarmup, sessionWarmupKey } from '../hooks/use-sessions.ts';
import { paneSwipeModeSignal } from '../lib/shell-signals.ts';
import type { RightPanelId } from '../panels/panel-pins.ts';
import { sessionTitle } from '../sidebar/session-title.ts';
import { createKeyboardPort, type KeyboardPort } from './keyboard-port.ts';
import type { OnboardingProps } from './onboarding-state.tsx';
import type { PaneActions } from './pane-actions-context.tsx';
import type { PaneLayoutRendererProps } from './pane-grid.tsx';
import type { GridSlotEntry } from './pane-slot-cell.tsx';
import { loadPaneSwipeMode, type PaneSwipeMode, savePaneSwipeMode } from './pane-swipe-intent.ts';
import {
  clampMobilePage,
  mobilePageCount,
  mobilePageForIndex,
  mobileVisiblePaneLimit,
  resolveEffectiveTemplate,
  visibleMobileSlice,
} from './panes.ts';
import type { PaneThreadSnapshot } from './session-pane.tsx';
import { buildSplitCandidates, type SplitCandidate } from './split-candidates.ts';
import type { PaneSwipeVariant } from './use-pane-swipe.ts';
import { usePaneSwipe as usePaneSwipeHandlers } from './use-pane-swipe.ts';
import type { WorkspacePaneSummary } from './workspace-pane-bar.tsx';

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

export interface ThreadPanePorts {
  readonly keyboard?: KeyboardPort | undefined;
  readonly now?: (() => number) | undefined;
}

export interface ThreadPaneProps {
  readonly paneState: ThreadPaneViewState;
  readonly shellState: ThreadPaneShellState;
  readonly onboarding: OnboardingProps;
  readonly actions: PaneActions;
  /** Swappable split-pane grid engine; defaults to `PaneResizableGrid`. */
  readonly layoutRenderer?: ComponentType<PaneLayoutRendererProps> | undefined;
  readonly onActiveSnapshotChange?: ((snapshot: PaneThreadSnapshot | null) => void) | undefined;
  /** Optional host ports (keyboard binding / clock) for embedding and tests. */
  readonly ports?: ThreadPanePorts | undefined;
}

export function countPendingForSession(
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

/** Escape exits maximized pane layout unless an inner control already handled it. */
export function isMaximizeEscapeEvent(event: Pick<KeyboardEvent, 'key' | 'defaultPrevented'>): boolean {
  return event.key === 'Escape' && !event.defaultPrevented;
}

/**
 * Thread-pane state, persistence sync, mobile page/swipe math, and desktop
 * layout callbacks. Keeps the organism render tree focused on composition.
 */
export function useThreadPaneState({
  paneState,
  shellState,
  actions,
  onActiveSnapshotChange,
  ports,
}: Pick<ThreadPaneProps, 'paneState' | 'shellState' | 'actions' | 'onActiveSnapshotChange'> & {
  readonly ports?: ThreadPanePorts | undefined;
}) {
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
  // sessionId -> the (model) selection whose warm-up was started. Cleared when
  // the pane moves to another session so returning retries a failed warm-up.
  const preparedWarmupRef = useRef<Map<string, string>>(new Map());

  useEffect(() => {
    const id = activeSession?.id;
    return () => {
      if (id !== undefined) preparedWarmupRef.current.delete(id);
    };
  }, [activeSession?.id]);

  useEffect(() => {
    if (!activeSession) return;
    if (activeSession.state !== 'idle' && activeSession.state !== 'unknown') return;
    const adapter = adapters.find((candidate) => candidate.id === activeSession.adapterId);
    const effortLearnable =
      adapter !== undefined &&
      adapter.capabilities.effort !== false &&
      (adapter.effort?.levels.length ?? 0) === 0;
    if (!sessionNeedsWarmup(activeSession, effortLearnable)) return;
    const key = sessionWarmupKey(activeSession);
    if (preparedWarmupRef.current.get(activeSession.id) === key) return;
    preparedWarmupRef.current.set(activeSession.id, key);
    // Warm-up facts arrive over SSE AND in this response: upserting it makes the
    // effort chip and context window appear immediately on a blank or resumed
    // thread, and a model switch (new key) warms the new model's catalogue.
    void client
      .prepareSession(activeSession.id, { warmup: true })
      .then((prepared) => upsertSession(prepared))
      .catch(() => {});
  }, [activeSession, adapters, client, upsertSession]);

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

  useEffect(() => {
    if (maximizedSession === undefined || onToggleMaximizePane === undefined) return;
    const keyboardPort = ports?.keyboard ?? createKeyboardPort();
    return keyboardPort.bindKeydown((event) => {
      if (!isMaximizeEscapeEvent(event)) return;
      onToggleMaximizePane(maximizedSession.id);
    });
  }, [maximizedSession, onToggleMaximizePane, ports?.keyboard]);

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
    return paneSwipeModeSignal.subscribe(() => {
      setSwipeMode(loadPaneSwipeMode());
    });
  }, []);

  const mobilePages = mobilePageCount(normalizedCells.length, mobilePerPage);
  const safeMobilePage = clampMobilePage(mobilePage, normalizedCells.length, mobilePerPage);

  useEffect(() => {
    if (!compact || !isGridView) return;
    const previousPage = lastSyncedMobilePageRef.current;
    lastSyncedMobilePageRef.current = safeMobilePage;
    if (previousPage === null || previousPage === safeMobilePage) return;
    if (keyboardCollapsed && activeSession !== undefined) return;
    const pageSessions = visibleMobileSlice(normalizedCells, safeMobilePage, mobilePerPage)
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
    safeMobilePage,
  ]);

  const canSwipeMobile =
    compact &&
    mobilePages > 1 &&
    maximizedSession === undefined &&
    !(keyboardCollapsed && activeSession !== undefined);

  const handleMobileSwipe = useCallback(
    (direction: 'prev' | 'next', variant: PaneSwipeVariant) => {
      const prevPage = safeMobilePage;
      const nextPage =
        direction === 'next' ? Math.min(mobilePages - 1, prevPage + 1) : Math.max(0, prevPage - 1);
      if (nextPage === prevPage) return;
      setMobilePage(nextPage);
      setSwipeAnimDir(direction);
      if (variant === 'body') {
        toast.push(`Pane page ${nextPage + 1} of ${mobilePages}`, 'info', {
          label: 'Undo',
          onClick: () => setMobilePage(prevPage),
        });
      }
    },
    [mobilePages, safeMobilePage, toast],
  );

  const barSwipeHandlers = usePaneSwipeHandlers({
    enabled: canSwipeMobile && swipeMode !== 'off',
    variant: 'bar',
    canPrev: safeMobilePage > 0,
    canNext: safeMobilePage < mobilePages - 1,
    onSwipe: handleMobileSwipe,
  });

  const bodySwipeHandlers = usePaneSwipeHandlers({
    enabled: canSwipeMobile && swipeMode === 'anywhere' && !composerFocused,
    variant: 'body',
    canPrev: safeMobilePage > 0,
    canNext: safeMobilePage < mobilePages - 1,
    onSwipe: handleMobileSwipe,
  });

  const openIdSet = useMemo(() => new Set(paneSessions.map((s) => s.id)), [paneSessions]);
  const splitCandidates = useMemo<SplitCandidate[]>(
    () => buildSplitCandidates(allSessions, openIdSet),
    [allSessions, openIdSet],
  );

  const now = ports?.now !== undefined ? ports.now() : Date.now();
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

  return {
    paneState,
    shellState,
    actions,
    paneSessions,
    activeSession,
    adapters,
    allSessions,
    attentionPending,
    status,
    compact,
    hasSessions,
    sessionsOpen,
    activePanel,
    sizes,
    savedPaneName,
    client,
    events,
    upsertSession,
    toast,
    onAssignSlotSession,
    onFocusPane,
    onSelectSession,
    snapshotsBySession,
    setSnapshotsBySession,
    resetNonce,
    mobilePage,
    setMobilePage,
    swipeMode,
    swipeAnimDir,
    setSwipeAnimDir,
    composerFocused,
    setComposerFocused,
    authDrift,
    setAuthDrift,
    paneScopeValue,
    normalizedCells,
    isGridView,
    effectiveTemplate,
    mobilePerPage,
    maximizedSession,
    keyboardCollapsed,
    handleSnapshotChange,
    handleLayoutUserChange,
    handleResetSizes,
    handleChangeSwipeMode,
    mobilePages,
    safeMobilePage,
    barSwipeHandlers,
    bodySwipeHandlers,
    splitCandidates,
    keyboardFocusedPane,
    activeSlotIndex,
    maximizedSlotIndex,
    visibleCells,
    activeWaitingCount,
    paneSummaries,
    now,
  };
}
export type ThreadPaneModel = ReturnType<typeof useThreadPaneState>;
