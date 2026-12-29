import type { Pane, PaneTemplateId, Session } from '@dirijen/web-sdk';
import type { PaneApi } from '@dirijen/web-sdk/client';
import { useToast } from '@dirijen/web-sdk/ui';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  findMatchingSavedPane,
  findReusablePaneForOpen,
  planAssignSessionToPane,
} from '../lib/pane-manager-logic.ts';
import { MAX_OPEN_PANES, removeSessionFromPane } from '../lib/pane-membership.ts';
import { refusalOf } from '../thread/controls/refusal.tsx';
import {
  assignSessionToGridSlot,
  clearGridSlot,
  closePane,
  collapseToActivePane,
  defaultTemplateForCount,
  extractWorkspacePaneSettings,
  focusPane,
  openWorkspacePaneState,
  type PaneLayoutState,
  paneNameFromSessions,
  paneWithMember,
  setPaneSizes,
  setPaneTemplate,
  toggleMaximizePane,
} from '../thread/panes.ts';

export interface PaneDialogState {
  readonly open: boolean;
  readonly pane: Pane | null;
  readonly initialSessionIds?: readonly string[];
  readonly initialTemplate?: PaneTemplateId;
}

export interface UsePaneManagerOptions {
  readonly client: PaneApi;
  readonly panes: readonly Pane[];
  readonly paneSessions: readonly Session[];
  readonly sessionById: ReadonlyMap<string, Session>;
  readonly currentPaneState: PaneLayoutState;
  readonly commitPaneState: (next: PaneLayoutState, pushHistory?: boolean) => void;
  readonly upsertPane: (pane: Pane) => void;
  readonly removePane: (paneId: string) => void;
}

/**
 * Coordinates multi-pane CRUD, debounced server persistence, URL hydration, and
 * slot assignments behind a clean hook boundary so `Shell` remains focused on
 * top-level app framing.
 */
export function usePaneManager({
  client,
  panes,
  paneSessions,
  sessionById,
  currentPaneState,
  commitPaneState,
  upsertPane,
  removePane,
}: UsePaneManagerOptions) {
  const toast = useToast();
  const [paneDialog, setPaneDialog] = useState<PaneDialogState>({ open: false, pane: null });
  const mountedRef = useRef(true);
  const panesRef = useRef(panes);
  panesRef.current = panes;
  const currentPaneStateRef = useRef(currentPaneState);
  currentPaneStateRef.current = currentPaneState;
  const paneRevisionsRef = useRef(new Map<string, number>());
  const pendingPaneWritesRef = useRef(
    new Map<string, { readonly timer: ReturnType<typeof setTimeout>; readonly flush: () => void }>(),
  );

  const findPaneById = useCallback((paneId: string | null | undefined): Pane | undefined => {
    if (!paneId) return undefined;
    return panesRef.current.find((pane) => pane.id === paneId);
  }, []);

  const publishPane = useCallback(
    (pane: Pane): void => {
      const current = panesRef.current;
      const index = current.findIndex((candidate) => candidate.id === pane.id);
      panesRef.current =
        index < 0
          ? [...current, pane]
          : current.map((candidate) => (candidate.id === pane.id ? pane : candidate));
      upsertPane(pane);
    },
    [upsertPane],
  );

  const nextPaneRevision = useCallback((paneId: string): number => {
    const next = (paneRevisionsRef.current.get(paneId) ?? 0) + 1;
    paneRevisionsRef.current.set(paneId, next);
    return next;
  }, []);

  const sendPaneUpdate = useCallback(
    (
      paneId: string,
      body: Parameters<PaneApi['updatePane']>[1],
      revision: number,
      handlers: {
        readonly rollback?: Pane | undefined;
        readonly onSuccess?: ((updated: Pane) => void) | undefined;
        readonly onError?: ((error: unknown) => void) | undefined;
      } = {},
    ): void => {
      void client
        .updatePane(paneId, body)
        .then((updated) => {
          if (!mountedRef.current || paneRevisionsRef.current.get(paneId) !== revision) return;
          publishPane(updated);
          handlers.onSuccess?.(updated);
        })
        .catch((error: unknown) => {
          if (!mountedRef.current || paneRevisionsRef.current.get(paneId) !== revision) return;
          if (handlers.rollback !== undefined) publishPane(handlers.rollback);
          handlers.onError?.(error);
        });
    },
    [client, publishPane],
  );

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      // Debounced geometry is real user work: flush its latest payload, but do
      // not let a late completion publish into a replacement hook instance.
      for (const pending of pendingPaneWritesRef.current.values()) {
        clearTimeout(pending.timer);
        pending.flush();
      }
      pendingPaneWritesRef.current.clear();
      mountedRef.current = false;
      for (const [paneId, revision] of paneRevisionsRef.current) {
        paneRevisionsRef.current.set(paneId, revision + 1);
      }
    };
  }, []);

  const commitLatestPaneState = useCallback(
    (next: PaneLayoutState): void => {
      currentPaneStateRef.current = next;
      commitPaneState(next);
    },
    [commitPaneState],
  );

  const persistActivePaneSettings = useCallback(
    (nextState: PaneLayoutState, immediate = false) => {
      const targetId = nextState.workspacePaneId;
      if (!targetId) return;
      const found = findPaneById(targetId);
      if (!found) return;
      const nextSettings = extractWorkspacePaneSettings(nextState);
      const validIds = nextState.paneIds.filter((sid) => sessionById.has(sid));
      const body: Parameters<PaneApi['updatePane']>[1] = {
        sessionIds: validIds,
        ...(nextSettings !== undefined ? { settings: nextSettings } : {}),
      };
      const revision = nextPaneRevision(targetId);
      // Local edits win immediately, including when a previous request or an
      // older rollback settles before the debounce has fired.
      publishPane({ ...found, ...body });
      const previous = pendingPaneWritesRef.current.get(targetId);
      if (previous !== undefined) clearTimeout(previous.timer);
      const flush = (): void => {
        pendingPaneWritesRef.current.delete(targetId);
        sendPaneUpdate(targetId, body, revision, { rollback: found });
      };
      if (immediate) {
        flush();
        return;
      }
      const timer = setTimeout(flush, 300);
      pendingPaneWritesRef.current.set(targetId, { timer, flush });
    },
    [findPaneById, nextPaneRevision, publishPane, sendPaneUpdate, sessionById],
  );

  const handleFocusPane = useCallback(
    (sessionId: string) => {
      commitLatestPaneState(focusPane(currentPaneStateRef.current, sessionId));
    },
    [commitLatestPaneState],
  );

  const handleClosePane = useCallback(
    (sessionId: string) => {
      const next = closePane(currentPaneStateRef.current, sessionId);
      commitLatestPaneState(next);
      persistActivePaneSettings(next, true);
    },
    [commitLatestPaneState, persistActivePaneSettings],
  );

  const handleCollapsePanes = useCallback(() => {
    commitLatestPaneState(collapseToActivePane(currentPaneStateRef.current));
  }, [commitLatestPaneState]);

  const handleChangeTemplate = useCallback(
    (nextTemplate: PaneTemplateId) => {
      const next = setPaneTemplate(currentPaneStateRef.current, nextTemplate);
      commitLatestPaneState(next);
      persistActivePaneSettings(next, true);
    },
    [commitLatestPaneState, persistActivePaneSettings],
  );

  const handleChangeSizes = useCallback(
    (nextSizes: Record<string, number>) => {
      const next = setPaneSizes(currentPaneStateRef.current, nextSizes);
      commitLatestPaneState(next);
      persistActivePaneSettings(next, false);
    },
    [commitLatestPaneState, persistActivePaneSettings],
  );

  const handleResetSizes = useCallback(() => {
    const next = setPaneSizes(currentPaneStateRef.current, undefined);
    commitLatestPaneState(next);
    persistActivePaneSettings(next, true);
  }, [commitLatestPaneState, persistActivePaneSettings]);

  const handleToggleMaximizePane = useCallback(
    (sessionId: string) => {
      const next = toggleMaximizePane(currentPaneStateRef.current, sessionId);
      commitLatestPaneState(next);
      persistActivePaneSettings(next, true);
    },
    [commitLatestPaneState, persistActivePaneSettings],
  );

  const handleOpenPane = useCallback(
    (pane: Pane, focusSessionId?: string) => {
      const validIds = new Set(sessionById.keys());
      commitLatestPaneState(openWorkspacePaneState(pane, validIds, focusSessionId));
    },
    [commitLatestPaneState, sessionById],
  );

  /**
   * Opens `sessionId` next to what is already open.
   *
   * A split only exists as a saved pane, so this either adds the session to the
   * open pane, reuses a pane that already holds both, or creates a new one —
   * never an unsaved layout that the URL cannot round-trip.
   */
  const handleOpenInPane = useCallback(
    (sessionId: string) => {
      if (!sessionById.has(sessionId)) return;
      const paneState = currentPaneStateRef.current;
      if (paneState.workspacePaneId && paneState.paneIds.includes(sessionId)) {
        commitLatestPaneState(focusPane(paneState, sessionId));
        return;
      }

      const openPane = findPaneById(paneState.workspacePaneId);
      if (openPane) {
        const update = paneWithMember(openPane, sessionId);
        if (update === null) {
          toast.push(`“${openPane.name}” already holds ${MAX_OPEN_PANES} sessions.`, 'info');
          return;
        }
        const revision = nextPaneRevision(openPane.id);
        publishPane({ ...openPane, ...update });
        sendPaneUpdate(openPane.id, update, revision, {
          rollback: openPane,
          onSuccess: (updated) => {
            const latest = currentPaneStateRef.current;
            if (latest.workspacePaneId === updated.id && !latest.paneIds.includes(sessionId)) {
              commitLatestPaneState(openWorkspacePaneState(updated, new Set(sessionById.keys()), sessionId));
            }
          },
          onError: (error) => toast.push(refusalOf(error).message, 'destructive'),
        });
        return;
      }

      const companionId = paneState.activeId ?? paneState.paneIds[0] ?? null;
      const reusable = findReusablePaneForOpen(panesRef.current, sessionId, companionId);
      if (reusable) {
        handleOpenPane(reusable, sessionId);
        return;
      }
      if (companionId === null) {
        commitLatestPaneState({ paneIds: [sessionId], activeId: sessionId });
        return;
      }

      const members = [companionId, sessionId];
      void client
        .createPane({
          name: paneNameFromSessions([sessionById.get(companionId), sessionById.get(sessionId)]),
          sessionIds: members,
          settings: { template: defaultTemplateForCount(members.length), slots: members },
        })
        .then((created) => {
          if (!mountedRef.current) return;
          publishPane(created);
          commitLatestPaneState(openWorkspacePaneState(created, new Set(sessionById.keys()), sessionId));
        })
        .catch((error: unknown) => {
          if (mountedRef.current) toast.push(refusalOf(error).message, 'destructive');
        });
    },
    [
      client,
      commitLatestPaneState,
      findPaneById,
      handleOpenPane,
      nextPaneRevision,
      publishPane,
      sendPaneUpdate,
      sessionById,
      toast,
    ],
  );

  const handleAssignSlotSession = useCallback(
    (slotIndex: number, sessionId: string) => {
      if (!sessionById.has(sessionId)) return;
      const next = assignSessionToGridSlot(currentPaneStateRef.current, slotIndex, sessionId);
      commitLatestPaneState(next);
      persistActivePaneSettings(next, true);
    },
    [commitLatestPaneState, persistActivePaneSettings, sessionById],
  );

  const handleClearSlot = useCallback(
    (slotIndex: number) => {
      const next = clearGridSlot(currentPaneStateRef.current, slotIndex);
      commitLatestPaneState(next);
      persistActivePaneSettings(next, true);
    },
    [commitLatestPaneState, persistActivePaneSettings],
  );

  const handleDeletePane = useCallback(
    (pane: Pane) => {
      const revision = nextPaneRevision(pane.id);
      void client
        .deletePane(pane.id)
        .then(() => {
          if (!mountedRef.current || paneRevisionsRef.current.get(pane.id) !== revision) return;
          panesRef.current = panesRef.current.filter((candidate) => candidate.id !== pane.id);
          removePane(pane.id);
          const latest = currentPaneStateRef.current;
          if (latest.workspacePaneId === pane.id) {
            commitLatestPaneState(collapseToActivePane(latest));
          }
        })
        .catch((error: unknown) => {
          if (mountedRef.current && paneRevisionsRef.current.get(pane.id) === revision) {
            toast.push(refusalOf(error).message, 'destructive');
          }
        });
    },
    [client, commitLatestPaneState, nextPaneRevision, removePane, toast],
  );

  const handleAssignSessionToPane = useCallback(
    (sessionId: string, paneId: string) => {
      const targetPane = findPaneById(paneId);
      if (!targetPane) return;
      const plan = planAssignSessionToPane(targetPane, sessionId);
      if (!plan.ok) {
        if (plan.reason === 'full') {
          toast.push(`“${targetPane.name}” already holds ${MAX_OPEN_PANES} sessions.`, 'info');
        }
        return;
      }

      const revision = nextPaneRevision(targetPane.id);
      sendPaneUpdate(targetPane.id, plan.update, revision, {
        onSuccess: (updated) => {
          const latest = currentPaneStateRef.current;
          if (latest.workspacePaneId === updated.id) {
            commitLatestPaneState(
              openWorkspacePaneState(updated, new Set(sessionById.keys()), latest.activeId ?? sessionId),
            );
          }
          toast.push(`Added to “${targetPane.name}”.`, 'success');
        },
        onError: (error) => toast.push(refusalOf(error).message, 'destructive'),
      });
    },
    [commitLatestPaneState, findPaneById, nextPaneRevision, sendPaneUpdate, sessionById, toast],
  );

  const handleRemoveSessionFromPane = useCallback(
    (sessionId: string, paneId: string) => {
      const targetPane = findPaneById(paneId);
      if (!targetPane) return;
      const removed = removeSessionFromPane(targetPane, sessionId);
      if (removed === targetPane) return;
      const revision = nextPaneRevision(targetPane.id);
      sendPaneUpdate(
        targetPane.id,
        {
          sessionIds: removed.sessionIds,
          ...(removed.settings !== undefined ? { settings: removed.settings } : {}),
        },
        revision,
        {
          onSuccess: (updated) => {
            const latest = currentPaneStateRef.current;
            if (latest.workspacePaneId === updated.id) {
              commitLatestPaneState(
                openWorkspacePaneState(updated, new Set(sessionById.keys()), latest.activeId ?? undefined),
              );
            }
            toast.push(`Removed from “${targetPane.name}”.`, 'success');
          },
          onError: (error) => toast.push(refusalOf(error).message, 'destructive'),
        },
      );
    },
    [commitLatestPaneState, findPaneById, nextPaneRevision, sendPaneUpdate, sessionById, toast],
  );

  const matchingSavedPane = useMemo(
    () =>
      findMatchingSavedPane(
        panes,
        currentPaneState.workspacePaneId,
        paneSessions.map((s) => s.id),
        new Set(sessionById.keys()),
      ),
    [currentPaneState.workspacePaneId, paneSessions, panes, sessionById],
  );

  const openPaneIdsSet = useMemo(() => new Set(paneSessions.map((s) => s.id)), [paneSessions]);

  const openCreatePaneDialog = useCallback(
    (initialSessionIds?: readonly string[], initialTemplate?: PaneTemplateId) => {
      setPaneDialog({
        open: true,
        pane: null,
        ...(initialSessionIds !== undefined ? { initialSessionIds } : {}),
        ...(initialTemplate !== undefined ? { initialTemplate } : {}),
      });
    },
    [],
  );

  const openEditPaneDialog = useCallback((pane: Pane) => {
    setPaneDialog({ open: true, pane });
  }, []);

  return {
    paneDialog,
    setPaneDialog,
    openCreatePaneDialog,
    openEditPaneDialog,
    matchingSavedPane,
    openPaneIdsSet,
    handleOpenInPane,
    handleFocusPane,
    handleClosePane,
    handleCollapsePanes,
    handleChangeTemplate,
    handleChangeSizes,
    handleResetSizes,
    handleToggleMaximizePane,
    handleOpenPane,
    handleAssignSlotSession,
    handleClearSlot,
    handleDeletePane,
    handleAssignSessionToPane,
    handleRemoveSessionFromPane,
  };
}
