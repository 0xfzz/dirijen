/**
 * Action object builders for the shell regions (thread panes and sessions
 * sidebar), extracted from the shell component to keep it focused on framing.
 */

import type { Session, Workspace } from '@dirijen/web-sdk';
import { useCallback, useMemo } from 'react';
import type { usePaneManager } from '../hooks/use-pane-manager.ts';
import type { InspectorTab } from '../panels/detail-panel.tsx';
import type { SettingsSectionId } from '../settings/settings-dialog.tsx';
import type { SidebarActions } from '../sidebar/sidebar-context.tsx';
import type { PaneActions } from '../thread/pane-actions-context.tsx';
import type { SettingsDialogState, WorkspaceDialogState } from './use-shell-dialogs.ts';

type PaneManager = ReturnType<typeof usePaneManager>;

export interface ShellPaneActionsOptions {
  readonly paneManager: PaneManager;
  readonly onSelect: (sessionId: string | null) => void;
  readonly onToggleSessions: () => void;
  readonly onTogglePanel: (tab: InspectorTab) => void;
  readonly onDeleteSession: (session: Session) => void;
}

export function useShellPaneActions({
  paneManager,
  onSelect,
  onToggleSessions,
  onTogglePanel,
  onDeleteSession,
}: ShellPaneActionsOptions): PaneActions {
  const handleCreateNamedPaneForActiveSession = useCallback(() => {
    paneManager.openCreatePaneDialog();
  }, [paneManager.openCreatePaneDialog]);

  return useMemo<PaneActions>(
    () => ({
      onEditPaneSetup:
        paneManager.matchingSavedPane !== undefined
          ? () => {
              if (paneManager.matchingSavedPane) {
                paneManager.openEditPaneDialog(paneManager.matchingSavedPane);
              }
            }
          : undefined,
      onCreateNamedPane: handleCreateNamedPaneForActiveSession,
      onAssignSlotSession: paneManager.handleAssignSlotSession,
      onClearSlot: paneManager.handleClearSlot,
      onChangeTemplate: paneManager.handleChangeTemplate,
      onChangeSizes: paneManager.handleChangeSizes,
      onResetSizes: paneManager.handleResetSizes,
      onToggleMaximizePane: paneManager.handleToggleMaximizePane,
      onToggleSessions,
      onSelectSession: (id) => onSelect(id),
      onTogglePanel,
      onDeleteSession,
      onFocusPane: paneManager.handleFocusPane,
      onClosePane: paneManager.handleClosePane,
      onOpenInPane: paneManager.handleOpenInPane,
      onCollapsePanes: paneManager.handleCollapsePanes,
    }),
    [
      handleCreateNamedPaneForActiveSession,
      onDeleteSession,
      onSelect,
      onTogglePanel,
      onToggleSessions,
      paneManager.handleAssignSlotSession,
      paneManager.handleClearSlot,
      paneManager.handleChangeTemplate,
      paneManager.handleChangeSizes,
      paneManager.handleResetSizes,
      paneManager.handleToggleMaximizePane,
      paneManager.handleFocusPane,
      paneManager.handleClosePane,
      paneManager.handleOpenInPane,
      paneManager.handleCollapsePanes,
      paneManager.matchingSavedPane,
      paneManager.openEditPaneDialog,
    ],
  );
}

export interface ShellSidebarActionsOptions {
  readonly paneManager: PaneManager;
  readonly compact: boolean;
  readonly onSelect: (sessionId: string | null) => void;
  readonly onOpenGallery?: (() => void) | undefined;
  readonly onLogout?: (() => void) | undefined;
  readonly openGallery: () => void;
  readonly openNewSession: (tab?: 'new' | 'resume', cwd?: string, workspaceId?: string) => void;
  readonly archiveSession: (session: Session) => void;
  readonly moveSessionToWorkspace: (sessionId: string, targetWorkspaceId: string) => void;
  readonly onRefresh: () => void;
  readonly setSessionsOpen: (open: boolean) => void;
  readonly setWorkspaceDialog: (next: WorkspaceDialogState) => void;
  readonly setWorktreeTarget: (target: Workspace | null) => void;
  readonly setSettingsDialog: (next: SettingsDialogState) => void;
  readonly setRenameTarget: (target: Session | null) => void;
  readonly setDeleteTarget: (target: Session | null) => void;
}

export function useShellSidebarActions({
  paneManager,
  compact,
  onSelect,
  onOpenGallery,
  onLogout,
  openGallery,
  openNewSession,
  archiveSession,
  moveSessionToWorkspace,
  onRefresh,
  setSessionsOpen,
  setWorkspaceDialog,
  setWorktreeTarget,
  setSettingsDialog,
  setRenameTarget,
  setDeleteTarget,
}: ShellSidebarActionsOptions): SidebarActions {
  return useMemo<SidebarActions>(
    () => ({
      onSelect: (id) => onSelect(id),
      onOpenInPane: paneManager.handleOpenInPane,
      onOpenPane: paneManager.handleOpenPane,
      onCreatePane: (initialSession, initialTemplate) =>
        paneManager.openCreatePaneDialog(initialSession ? [initialSession.id] : undefined, initialTemplate),
      onEditPane: paneManager.openEditPaneDialog,
      onDeletePane: paneManager.handleDeletePane,
      onAssignSessionToPane: paneManager.handleAssignSessionToPane,
      onRemoveSessionFromPane: paneManager.handleRemoveSessionFromPane,
      onRefresh,
      onCreate: () => openNewSession('new'),
      onCreateInWorkspace: (cwd, workspaceId) => openNewSession('new', cwd, workspaceId),
      onCreateWorkspace: () => setWorkspaceDialog({ open: true, workspace: null }),
      onEditWorkspace: (target) => setWorkspaceDialog({ open: true, workspace: target }),
      onCreateWorktree: (target) => setWorktreeTarget(target),
      onOpenSettings: (section) => {
        if (compact) setSessionsOpen(false);
        setSettingsDialog({ open: true, tab: (section ?? 'general') as SettingsSectionId });
      },
      onOpenPolicy: () => {
        if (compact) setSessionsOpen(false);
        setSettingsDialog({ open: true, tab: 'policy' });
      },
      onOpenPlugins: () => {
        if (compact) setSessionsOpen(false);
        setSettingsDialog({ open: true, tab: 'plugins' });
      },
      onOpenGallery: onOpenGallery === undefined ? undefined : openGallery,
      onLogout,
      onRenameSession: (target) => setRenameTarget(target),
      onArchiveSession: archiveSession,
      onDeleteSession: (target) => setDeleteTarget(target),
      onMoveSessionToWorkspace: moveSessionToWorkspace,
      onNavigated: compact ? () => setSessionsOpen(false) : undefined,
    }),
    [
      archiveSession,
      compact,
      moveSessionToWorkspace,
      onLogout,
      onRefresh,
      onOpenGallery,
      onSelect,
      openGallery,
      openNewSession,
      paneManager.handleAssignSessionToPane,
      paneManager.handleDeletePane,
      paneManager.handleOpenInPane,
      paneManager.handleOpenPane,
      paneManager.handleRemoveSessionFromPane,
      paneManager.openCreatePaneDialog,
      paneManager.openEditPaneDialog,
      setDeleteTarget,
      setRenameTarget,
      setSessionsOpen,
      setSettingsDialog,
      setWorktreeTarget,
      setWorkspaceDialog,
    ],
  );
}
