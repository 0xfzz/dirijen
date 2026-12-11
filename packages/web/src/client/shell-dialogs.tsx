import type { Pane, PaneTemplateId, Session, Subworkspace, Workspace } from '@dirijen/web-sdk';
import type { WireClient } from '@dirijen/web-sdk/client';
import { useToast } from '@dirijen/web-sdk/ui';
import { SettingsDialog, type SettingsSectionId } from './settings/settings-dialog.tsx';
import { PaneDialog } from './sidebar/pane-dialog.tsx';
import { forgetSessionTitle } from './sidebar/session-title.ts';
import { WorkspaceDialog } from './sidebar/workspace-dialog.tsx';
import { WorktreeDialog } from './sidebar/worktree-dialog.tsx';
import { DeleteSessionDialog } from './thread/controls/delete-dialog.tsx';
import { RenameDialog } from './thread/controls/rename-dialog.tsx';
import { closePane, type PaneLayoutState } from './thread/panes.ts';

interface ShellDialogsProps {
  readonly client: WireClient;
  readonly allSessions: readonly Session[];
  readonly selectedId: string | null;
  readonly activeSessionId: string | undefined;
  readonly currentPaneState: PaneLayoutState;
  readonly paneCount: number;
  readonly workspaceDialog: { open: boolean; workspace: Workspace | null };
  readonly onWorkspaceDialogOpenChange: (open: boolean) => void;
  readonly paneDialog: {
    open: boolean;
    pane: Pane | null;
    initialSessionIds?: readonly string[] | undefined;
    initialTemplate?: PaneTemplateId | undefined;
  };
  readonly onPaneDialogOpenChange: (open: boolean) => void;
  readonly worktreeTarget: Workspace | null;
  readonly onClearWorktreeTarget: () => void;
  readonly renameTarget: Session | null;
  readonly onClearRenameTarget: () => void;
  readonly deleteTarget: Session | null;
  readonly onClearDeleteTarget: () => void;
  readonly settingsDialog: { open: boolean; tab: SettingsSectionId };
  readonly onSettingsOpenChange: (open: boolean) => void;
  readonly onSettingsSectionChange: (tab: SettingsSectionId) => void;
  readonly onLogout?: (() => void) | undefined;
  readonly onOpenGallery?: (() => void) | undefined;
  readonly onSelect: (sessionId: string | null) => void;
  readonly onOpenPane: (pane: Pane, focusSessionId?: string) => void;
  readonly onOpenNewSession: (tab?: 'new' | 'resume', cwd?: string, workspaceId?: string) => void;
  readonly commitPaneState: (next: PaneLayoutState) => void;
  readonly sessionsActions: {
    readonly refresh: () => void;
    readonly upsertSession: (session: Session) => void;
    readonly removeSession: (sessionId: string) => void;
    readonly upsertWorkspace: (workspace: Workspace) => void;
    readonly removeWorkspace: (workspaceId: string) => void;
    readonly upsertPane: (pane: Pane) => void;
  };
}

/** Renders all shell-level modal dialogs (workspace, pane, worktree, rename, delete, policy). */
export function ShellDialogs({
  client,
  allSessions,
  selectedId,
  activeSessionId,
  currentPaneState,
  paneCount,
  workspaceDialog,
  onWorkspaceDialogOpenChange,
  paneDialog,
  onPaneDialogOpenChange,
  worktreeTarget,
  onClearWorktreeTarget,
  renameTarget,
  onClearRenameTarget,
  deleteTarget,
  onClearDeleteTarget,
  settingsDialog,
  onSettingsOpenChange,
  onSettingsSectionChange,
  onLogout,
  onOpenGallery,
  onSelect,
  onOpenPane,
  onOpenNewSession,
  commitPaneState,
  sessionsActions,
}: ShellDialogsProps) {
  const toast = useToast();

  return (
    <>
      <WorkspaceDialog
        open={workspaceDialog.open}
        onOpenChange={onWorkspaceDialogOpenChange}
        workspace={workspaceDialog.workspace}
        sessionCount={
          workspaceDialog.workspace
            ? allSessions.filter((s) => s.workspaceId === workspaceDialog.workspace?.id).length
            : 0
        }
        onSaved={(saved) => {
          sessionsActions.upsertWorkspace(saved);
          sessionsActions.refresh();
        }}
        onDeleted={(deletedId) => {
          sessionsActions.removeWorkspace(deletedId);
          if (selectedId && allSessions.some((s) => s.id === selectedId && s.workspaceId === deletedId)) {
            onSelect(null);
          }
          sessionsActions.refresh();
        }}
      />

      <PaneDialog
        open={paneDialog.open}
        onOpenChange={onPaneDialogOpenChange}
        pane={paneDialog.pane}
        existingPaneCount={paneCount}
        initialSessionIds={paneDialog.initialSessionIds}
        initialTemplate={paneDialog.initialTemplate}
        onSaved={(savedPane) => {
          sessionsActions.upsertPane(savedPane);
          toast.push(`Saved pane “${savedPane.name}”.`, 'success');
          onOpenPane(savedPane, savedPane.sessionIds[0]);
        }}
      />

      <WorktreeDialog
        open={worktreeTarget !== null}
        onOpenChange={(open) => {
          if (!open) onClearWorktreeTarget();
        }}
        workspace={worktreeTarget}
        candidateFolders={
          worktreeTarget
            ? allSessions.filter((s) => s.workspaceId === worktreeTarget.id).map((s) => s.cwd)
            : []
        }
        onCreated={(updatedWorkspace, subworkspace: Subworkspace) => {
          sessionsActions.upsertWorkspace(updatedWorkspace);
          sessionsActions.refresh();
          onOpenNewSession('new', subworkspace.cwd, updatedWorkspace.id);
        }}
      />

      {renameTarget === null ? null : (
        <RenameDialog
          client={client}
          session={renameTarget}
          open={true}
          onOpenChange={(open) => {
            if (!open) onClearRenameTarget();
          }}
          onRenamed={(updated) => {
            sessionsActions.upsertSession(updated);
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
            if (!open) onClearDeleteTarget();
          }}
          onDeleted={(deletedId) => {
            forgetSessionTitle(deletedId);
            sessionsActions.removeSession(deletedId);
            toast.push('Conversation deleted.', 'success');
            commitPaneState(closePane(currentPaneState, deletedId));
          }}
        />
      )}

      <SettingsDialog
        open={settingsDialog.open}
        onOpenChange={onSettingsOpenChange}
        activeSection={settingsDialog.tab}
        onSectionChange={onSettingsSectionChange}
        sessionId={activeSessionId}
        onLogout={onLogout}
        onOpenGallery={onOpenGallery}
      />
    </>
  );
}
