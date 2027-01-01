import type { Pane, PaneTemplateId, Session, Workspace } from '@dirijen/web-sdk';
import { createContext, useContext } from 'react';
import type { DraggedSessionPayload } from './session-drag.ts';

export interface SidebarActions {
  readonly onSelect: (sessionId: string) => void;
  readonly onOpenInPane?: ((sessionId: string) => void) | undefined;
  readonly onOpenPane?: ((pane: Pane, focusSessionId?: string) => void) | undefined;
  readonly onCreatePane?: ((initialSession?: Session, initialTemplate?: PaneTemplateId) => void) | undefined;
  readonly onEditPane?: ((pane: Pane) => void) | undefined;
  readonly onDeletePane?: ((pane: Pane) => void) | undefined;
  readonly onAssignSessionToPane?: ((sessionId: string, paneId: string) => void) | undefined;
  readonly onRemoveSessionFromPane?: ((sessionId: string, paneId: string) => void) | undefined;
  readonly onRefresh: () => void;
  readonly onCreate?: (() => void) | undefined;
  readonly onCreateInWorkspace?: ((cwd: string, workspaceId: string) => void) | undefined;
  readonly onCreateWorkspace?: (() => void) | undefined;
  readonly onEditWorkspace?: ((workspace: Workspace) => void) | undefined;
  readonly onCreateWorktree?: ((workspace: Workspace) => void) | undefined;
  readonly onOpenSettings?: ((section?: string) => void) | undefined;
  readonly onOpenPolicy?: (() => void) | undefined;
  readonly onOpenPlugins?: (() => void) | undefined;
  readonly onOpenGallery?: (() => void) | undefined;
  readonly onLogout?: (() => void) | undefined;
  readonly onRenameSession?: ((session: Session) => void) | undefined;
  readonly onArchiveSession?: ((session: Session) => void) | undefined;
  readonly onDeleteSession?: ((session: Session) => void) | undefined;
  readonly onMoveSessionToWorkspace?: ((sessionId: string, targetWorkspaceId: string) => void) | undefined;
  /** Desktop only: collapse the docked sidebar from its own header. */
  readonly onCollapseSidebar?: (() => void) | undefined;
  /** Opens the command palette from touch-friendly drawer chrome. */
  readonly onOpenPalette?: (() => void) | undefined;
  /** Compact only: close the drawer after a selection or from header. */
  readonly onNavigated?: (() => void) | undefined;
}

export interface SidebarScopeValue extends SidebarActions {
  readonly workspaces: readonly Workspace[];
  readonly panes: readonly Pane[];
  readonly draggingSession: DraggedSessionPayload | null;
  readonly onSessionDragStart: (payload: DraggedSessionPayload) => void;
  readonly onSessionDragEnd: () => void;
}

const SidebarActionsContext = createContext<SidebarScopeValue | null>(null);

export const SidebarActionsProvider = SidebarActionsContext.Provider;

export function useSidebarActions(): SidebarScopeValue {
  const ctx = useContext(SidebarActionsContext);
  if (ctx === null) {
    throw new Error('useSidebarActions must be used inside <SessionsSidebar>');
  }
  return ctx;
}
