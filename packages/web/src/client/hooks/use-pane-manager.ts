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
  defaultTemplateForCount,
  extractWorkspacePaneSettings,
  focusPane,
  getPaneTemplateSlotCount,
  MAX_OPEN_PANES,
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
  const panePersistTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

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

  const persistActivePaneSettings = useCallback(
    (nextState: PaneLayoutState, immediate = false) => {
      const targetId = nextState.workspacePaneId;
      if (!targetId) return;
      const found = findPaneById(targetId);
      if (!found) return;
      const nextSettings = extractWorkspacePaneSettings(nextState);
      const validIds = nextState.paneIds.filter((sid) => sessionById.has(sid));
      const optimistic: Pane = {
        ...found,
        sessionIds: validIds,
        ...(nextSettings !== undefined ? { settings: nextSettings } : {}),
      };
      // Sync local `panes` immediately so route/session re-renders in `usePaneView`
      // never snap back to stale pane settings while the PATCH is debounced or in flight.
      upsertPane(optimistic);
      const flush = () => {
        void client
          .updatePane(found.id, {
            sessionIds: validIds,
            ...(nextSettings !== undefined ? { settings: nextSettings } : {}),
          })
          .then((updated) => {
            upsertPane(updated);
          })
          .catch(() => {
            upsertPane(found);
          });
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

  const handleFocusPane = useCallback(
    (sessionId: string) => {
      commitPaneState(focusPane(currentPaneState, sessionId));
    },
    [commitPaneState, currentPaneState],
  );

  const handleClosePane = useCallback(
    (sessionId: string) => {
      const next = closePane(currentPaneState, sessionId);
      commitPaneState(next);
      persistActivePaneSettings(next, true);
    },
    [commitPaneState, currentPaneState, persistActivePaneSettings],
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
      const validIds = new Set(sessionById.keys());
      commitPaneState(openWorkspacePaneState(pane, validIds, focusSessionId));
    },
    [commitPaneState, sessionById],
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
      if (currentPaneState.workspacePaneId && currentPaneState.paneIds.includes(sessionId)) {
        commitPaneState(focusPane(currentPaneState, sessionId));
        return;
      }

      const openPane = findPaneById(currentPaneState.workspacePaneId);
      if (openPane) {
        const next = paneWithMember(openPane, sessionId);
        if (next === null) {
          toast.push(`“${openPane.name}” already holds ${MAX_OPEN_PANES} sessions.`, 'info');
          return;
        }
        void client
          .updatePane(openPane.id, next)
          .then((updated) => {
            upsertPane(updated);
            commitPaneState(openWorkspacePaneState(updated, new Set(sessionById.keys()), sessionId));
          })
          .catch((error: unknown) => {
            toast.push(refusalOf(error).message, 'destructive');
          });
        return;
      }

      const companionId = currentPaneState.activeId ?? currentPaneState.paneIds[0] ?? null;
      const reusable = panes.find((candidate) => {
        if (!candidate.sessionIds.includes(sessionId)) return false;
        return companionId === null || candidate.sessionIds.includes(companionId);
      });
      if (reusable) {
        handleOpenPane(reusable, sessionId);
        return;
      }
      if (companionId === null) {
        commitPaneState({ paneIds: [sessionId], activeId: sessionId });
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
          upsertPane(created);
          toast.push(`Created pane “${created.name}”.`, 'success');
          commitPaneState(openWorkspacePaneState(created, new Set(sessionById.keys()), sessionId));
        })
        .catch((error: unknown) => {
          toast.push(refusalOf(error).message, 'destructive');
        });
    },
    [
      client,
      commitPaneState,
      currentPaneState,
      findPaneById,
      handleOpenPane,
      panes,
      sessionById,
      toast,
      upsertPane,
    ],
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
      const currentTemplate = targetPane.settings?.template;
      const currentCap =
        currentTemplate !== undefined && currentTemplate !== 'single'
          ? getPaneTemplateSlotCount(currentTemplate, baseSlots.length)
          : 0;
      const nextTemplate =
        currentCap < baseSlots.length ? defaultTemplateForCount(baseSlots.length) : currentTemplate;

      void client
        .updatePane(targetPane.id, {
          sessionIds: nextSessionIds,
          settings: {
            ...targetPane.settings,
            ...(nextTemplate !== undefined ? { template: nextTemplate } : {}),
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
