import { MAX_WORKSPACE_PANE_SESSIONS, type Pane, type PaneTemplateId, type Session } from '@dirijen/web-sdk';
import type { PaneApi } from '@dirijen/web-sdk/client';
import { useToast } from '@dirijen/web-sdk/ui';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { refusalOf } from '../thread/controls/refusal.tsx';
import {
  assignSessionToGridSlot,
  clearGridSlot,
  closePane,
  collapseToActivePane,
  extractWorkspacePaneSettings,
  focusPane,
  MAX_OPEN_PANES,
  openSessionInPane,
  openWorkspacePaneState,
  type PaneLayoutState,
  setPaneSizes,
  setPaneTemplate,
  toggleMaximizePane,
} from '../thread/panes.ts';

export interface PaneDialogState {
  readonly open: boolean;
  readonly pane: Pane | null;
  readonly initialSessionIds?: readonly string[];
}

export interface UsePaneManagerOptions {
  readonly client: PaneApi;
  readonly panes: readonly Pane[];
  readonly loading: boolean;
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
  loading,
  paneSessions,
  sessionById,
  currentPaneState,
  commitPaneState,
  upsertPane,
  removePane,
}: UsePaneManagerOptions) {
  const toast = useToast();
  const [paneDialog, setPaneDialog] = useState<PaneDialogState>({ open: false, pane: null });
  const panePersistTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hydratedPaneRef = useRef<string | null>(null);

  useEffect(() => {
    return () => {
      if (panePersistTimerRef.current !== null) clearTimeout(panePersistTimerRef.current);
    };
  }, []);

  const findPaneById = useCallback(
    (paneId: string | null | undefined): Pane | undefined => {
      if (!paneId) return undefined;
      return panes.find((p) => p.id === paneId);
    },
    [panes],
  );

  // Hydrate server-saved pane settings when booting from a URL like `?pane=pane_a`
  // before local storage has been populated.
  useEffect(() => {
    if (loading) return;
    const targetId = currentPaneState.workspacePaneId;
    if (!targetId || hydratedPaneRef.current === targetId) return;
    const found = findPaneById(targetId);
    if (!found) return;
    hydratedPaneRef.current = targetId;
    const validIds = new Set(sessionById.keys());
    if (
      currentPaneState.template === undefined &&
      currentPaneState.slots === undefined &&
      currentPaneState.sizes === undefined &&
      currentPaneState.maximizedSessionId == null
    ) {
      commitPaneState(openWorkspacePaneState(found, validIds, currentPaneState.activeId ?? undefined));
    }
  }, [commitPaneState, currentPaneState, findPaneById, loading, sessionById]);

  const persistActivePaneSettings = useCallback(
    (nextState: PaneLayoutState, immediate = false) => {
      const targetId = nextState.workspacePaneId;
      if (!targetId) return;
      const found = findPaneById(targetId);
      if (!found) return;
      const nextSettings = extractWorkspacePaneSettings(nextState);
      const flush = () => {
        const latest = findPaneById(targetId);
        if (!latest) return;
        const validIds = nextState.paneIds.filter((sid) => sessionById.has(sid));
        void client
          .updatePane(latest.id, {
            sessionIds: validIds,
            ...(nextSettings !== undefined ? { settings: nextSettings } : {}),
          })
          .then((updated) => {
            upsertPane(updated);
          })
          .catch(() => {});
      };
      if (panePersistTimerRef.current !== null) {
        clearTimeout(panePersistTimerRef.current);
        panePersistTimerRef.current = null;
      }
      if (immediate) {
        flush();
      } else {
        panePersistTimerRef.current = setTimeout(flush, 300);
      }
    },
    [client, findPaneById, sessionById, upsertPane],
  );

  const handleOpenInPane = useCallback(
    (sessionId: string) => {
      const result = openSessionInPane(currentPaneState, sessionId);
      if (result.status === 'max-reached') {
        toast.push(`You can open up to ${MAX_OPEN_PANES} panes at once.`, 'info');
        return;
      }
      commitPaneState(result.state);
    },
    [commitPaneState, currentPaneState, toast],
  );

  const handleFocusPane = useCallback(
    (sessionId: string) => {
      commitPaneState(focusPane(currentPaneState, sessionId));
    },
    [commitPaneState, currentPaneState],
  );

  const handleClosePane = useCallback(
    (sessionId: string) => {
      commitPaneState(closePane(currentPaneState, sessionId));
    },
    [commitPaneState, currentPaneState],
  );

  const handleCollapsePanes = useCallback(() => {
    commitPaneState(collapseToActivePane(currentPaneState));
  }, [commitPaneState, currentPaneState]);

  const handleChangeTemplate = useCallback(
    (nextTemplate: PaneTemplateId) => {
      const next = setPaneTemplate(currentPaneState, nextTemplate);
      commitPaneState(next);
      persistActivePaneSettings(next, true);
    },
    [commitPaneState, currentPaneState, persistActivePaneSettings],
  );

  const handleChangeSizes = useCallback(
    (nextSizes: Record<string, number>) => {
      const next = setPaneSizes(currentPaneState, nextSizes);
      commitPaneState(next);
      persistActivePaneSettings(next, false);
    },
    [commitPaneState, currentPaneState, persistActivePaneSettings],
  );

  const handleResetSizes = useCallback(() => {
    const next = setPaneSizes(currentPaneState, undefined);
    commitPaneState(next);
    persistActivePaneSettings(next, true);
  }, [commitPaneState, currentPaneState, persistActivePaneSettings]);

  const handleToggleMaximizePane = useCallback(
    (sessionId: string) => {
      const next = toggleMaximizePane(currentPaneState, sessionId);
      commitPaneState(next);
      persistActivePaneSettings(next, true);
    },
    [commitPaneState, currentPaneState, persistActivePaneSettings],
  );

  const handleOpenPane = useCallback(
    (pane: Pane, focusSessionId?: string) => {
      hydratedPaneRef.current = pane.id;
      const validIds = new Set(sessionById.keys());
      commitPaneState(openWorkspacePaneState(pane, validIds, focusSessionId));
    },
    [commitPaneState, sessionById],
  );

  const handleAssignSlotSession = useCallback(
    (slotIndex: number, sessionId: string) => {
      if (!sessionById.has(sessionId)) return;
      const next = assignSessionToGridSlot(currentPaneState, slotIndex, sessionId);
      commitPaneState(next);
      persistActivePaneSettings(next, true);
    },
    [commitPaneState, currentPaneState, persistActivePaneSettings, sessionById],
  );

  const handleClearSlot = useCallback(
    (slotIndex: number) => {
      const next = clearGridSlot(currentPaneState, slotIndex);
      commitPaneState(next);
      persistActivePaneSettings(next, true);
    },
    [commitPaneState, currentPaneState, persistActivePaneSettings],
  );

  const handleDeletePane = useCallback(
    (pane: Pane) => {
      void client
        .deletePane(pane.id)
        .then(() => {
          removePane(pane.id);
          if (currentPaneState.workspacePaneId === pane.id) {
            commitPaneState(collapseToActivePane(currentPaneState));
          }
          toast.push(`Removed pane “${pane.name}”.`, 'success');
        })
        .catch((error: unknown) => {
          toast.push(refusalOf(error).message, 'destructive');
        });
    },
    [client, commitPaneState, currentPaneState, removePane, toast],
  );

  const handleAssignSessionToPane = useCallback(
    (sessionId: string, paneId: string) => {
      const targetPane = findPaneById(paneId);
      if (!targetPane) return;
      if (targetPane.sessionIds.includes(sessionId)) return;
      if (targetPane.sessionIds.length >= MAX_WORKSPACE_PANE_SESSIONS) {
        toast.push(`“${targetPane.name}” already holds ${MAX_WORKSPACE_PANE_SESSIONS} sessions.`, 'info');
        return;
      }
      const nextSessionIds = [...targetPane.sessionIds, sessionId];
      const baseSlots = [...(targetPane.settings?.slots ?? targetPane.sessionIds)];
      const emptyIdx = baseSlots.indexOf(null);
      if (emptyIdx !== -1) baseSlots[emptyIdx] = sessionId;
      else if (baseSlots.length < MAX_WORKSPACE_PANE_SESSIONS) baseSlots.push(sessionId);

      void client
        .updatePane(targetPane.id, {
          sessionIds: nextSessionIds,
          settings: {
            ...targetPane.settings,
            slots: baseSlots,
          },
        })
        .then((updated) => {
          upsertPane(updated);
          if (currentPaneState.workspacePaneId === updated.id) {
            commitPaneState(
              openWorkspacePaneState(
                updated,
                new Set(sessionById.keys()),
                currentPaneState.activeId ?? sessionId,
              ),
            );
          }
          toast.push(`Added to “${targetPane.name}”.`, 'success');
        })
        .catch((error: unknown) => {
          toast.push(refusalOf(error).message, 'destructive');
        });
    },
    [client, commitPaneState, currentPaneState, findPaneById, sessionById, toast, upsertPane],
  );

  const handleRemoveSessionFromPane = useCallback(
    (sessionId: string, paneId: string) => {
      const targetPane = findPaneById(paneId);
      if (!targetPane) return;
      const nextSessionIds = targetPane.sessionIds.filter((id) => id !== sessionId);
      const nextSlots = targetPane.settings?.slots?.map((sid) => (sid === sessionId ? null : sid));
      void client
        .updatePane(targetPane.id, {
          sessionIds: nextSessionIds,
          ...(targetPane.settings
            ? {
                settings: {
                  ...targetPane.settings,
                  ...(nextSlots !== undefined ? { slots: nextSlots } : {}),
                },
              }
            : {}),
        })
        .then((updated) => {
          upsertPane(updated);
          if (currentPaneState.workspacePaneId === updated.id) {
            commitPaneState(
              openWorkspacePaneState(
                updated,
                new Set(sessionById.keys()),
                currentPaneState.activeId ?? undefined,
              ),
            );
          }
          toast.push(`Removed from “${targetPane.name}”.`, 'success');
        })
        .catch((error: unknown) => {
          toast.push(refusalOf(error).message, 'destructive');
        });
    },
    [client, commitPaneState, currentPaneState, findPaneById, sessionById, toast, upsertPane],
  );

  const matchingSavedPane = useMemo(() => {
    const explicit = findPaneById(currentPaneState.workspacePaneId);
    if (explicit) return explicit;
    if (paneSessions.length <= 1) return undefined;
    const openSet = new Set(paneSessions.map((s) => s.id));
    return panes.find((pane) => {
      const valid = pane.sessionIds.filter((sid) => sessionById.has(sid));
      return valid.length === openSet.size && valid.every((sid) => openSet.has(sid));
    });
  }, [currentPaneState.workspacePaneId, findPaneById, paneSessions, panes, sessionById]);

  const canSaveAsWorkspacePane = useMemo(
    () => paneSessions.length > 1 && matchingSavedPane === undefined,
    [matchingSavedPane, paneSessions.length],
  );

  const openPaneIdsSet = useMemo(() => new Set(paneSessions.map((s) => s.id)), [paneSessions]);

  const openCreatePaneDialog = useCallback((initialSessionIds?: readonly string[]) => {
    setPaneDialog({
      open: true,
      pane: null,
      ...(initialSessionIds !== undefined ? { initialSessionIds } : {}),
    });
  }, []);

  const openEditPaneDialog = useCallback((pane: Pane) => {
    setPaneDialog({ open: true, pane });
  }, []);

  return {
    paneDialog,
    setPaneDialog,
    openCreatePaneDialog,
    openEditPaneDialog,
    matchingSavedPane,
    canSaveAsWorkspacePane,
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
