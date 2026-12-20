/**
 * Dialog, target, and draft state for the app shell: workspace/pane/settings/
 * worktree/rename/delete overlays plus the compact drawer dismissal rule.
 */

import type { Session, Workspace } from '@dirijen/web-sdk';
import { type Dispatch, type SetStateAction, useEffect, useRef, useState } from 'react';
import type { SettingsSectionId } from '../settings/settings-dialog.tsx';
import type { NewSessionDraft } from '../thread/onboarding-state.tsx';

export interface WorkspaceDialogState {
  open: boolean;
  workspace: Workspace | null;
}

export interface SettingsDialogState {
  open: boolean;
  tab: SettingsSectionId;
}

export interface ShellDialogsOptions {
  readonly compact: boolean;
  readonly initialSettingsTab: SettingsSectionId | undefined;
  readonly paneDialogOpen: boolean;
  readonly setSessionsOpen: (open: boolean) => void;
  readonly setDetailOpen: (open: boolean) => void;
  readonly setDetailMaximized: (maximized: boolean) => void;
}

export interface ShellDialogsController {
  readonly newSessionDraft: NewSessionDraft;
  readonly setNewSessionDraft: Dispatch<SetStateAction<NewSessionDraft>>;
  readonly workspaceDialog: WorkspaceDialogState;
  readonly setWorkspaceDialog: Dispatch<SetStateAction<WorkspaceDialogState>>;
  readonly worktreeTarget: Workspace | null;
  readonly setWorktreeTarget: Dispatch<SetStateAction<Workspace | null>>;
  readonly settingsDialog: SettingsDialogState;
  readonly setSettingsDialog: Dispatch<SetStateAction<SettingsDialogState>>;
  readonly renameTarget: Session | null;
  readonly setRenameTarget: Dispatch<SetStateAction<Session | null>>;
  readonly deleteTarget: Session | null;
  readonly setDeleteTarget: Dispatch<SetStateAction<Session | null>>;
  readonly dialogsEverOpenedRef: { current: boolean };
  readonly anyDialogOpen: boolean;
}

export function useShellDialogs({
  compact,
  initialSettingsTab,
  paneDialogOpen,
  setSessionsOpen,
  setDetailOpen,
  setDetailMaximized,
}: ShellDialogsOptions): ShellDialogsController {
  const [newSessionDraft, setNewSessionDraft] = useState<NewSessionDraft>({ nonce: 0, tab: 'new' });
  const [workspaceDialog, setWorkspaceDialog] = useState<WorkspaceDialogState>({
    open: false,
    workspace: null,
  });
  const [worktreeTarget, setWorktreeTarget] = useState<Workspace | null>(null);
  const [settingsDialog, setSettingsDialog] = useState<SettingsDialogState>({
    open: initialSettingsTab !== undefined,
    tab: initialSettingsTab ?? 'general',
  });

  useEffect(() => {
    setSettingsDialog((prev) => {
      if (initialSettingsTab === undefined) {
        return prev.open ? { ...prev, open: false } : prev;
      }
      return prev.open && prev.tab === initialSettingsTab ? prev : { open: true, tab: initialSettingsTab };
    });
  }, [initialSettingsTab]);
  const [renameTarget, setRenameTarget] = useState<Session | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Session | null>(null);

  const dialogsEverOpenedRef = useRef(false);
  const anyDialogOpen =
    workspaceDialog.open ||
    paneDialogOpen ||
    worktreeTarget !== null ||
    renameTarget !== null ||
    deleteTarget !== null ||
    settingsDialog.open;
  if (anyDialogOpen) dialogsEverOpenedRef.current = true;

  // Compact: drawers are modal sheets, so opening any dialog must dismiss both
  // first — otherwise two top-layer overlays trap each other's pointer events.
  useEffect(() => {
    if (!compact || !anyDialogOpen) return;
    setSessionsOpen(false);
    setDetailOpen(false);
    setDetailMaximized(false);
  }, [anyDialogOpen, compact, setDetailMaximized, setDetailOpen, setSessionsOpen]);

  return {
    newSessionDraft,
    setNewSessionDraft,
    workspaceDialog,
    setWorkspaceDialog,
    worktreeTarget,
    setWorktreeTarget,
    settingsDialog,
    setSettingsDialog,
    renameTarget,
    setRenameTarget,
    deleteTarget,
    setDeleteTarget,
    dialogsEverOpenedRef,
    anyDialogOpen,
  };
}
