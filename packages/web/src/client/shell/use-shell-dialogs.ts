/**
 * Dialog, target, and draft state for the app shell: workspace/pane/settings/
 * worktree/rename/delete overlays. Drawer dismissal rules live in
 * `useShellChrome`, which composes this hook with layout state.
 */

import type { Session, Workspace } from '@dirijen/web-sdk';
import { type Dispatch, type SetStateAction, useEffect, useState } from 'react';
import { DEFAULT_SETTINGS_SECTION_ID, type SettingsSectionId } from '../lib/settings-sections.ts';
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
  readonly initialSettingsTab: SettingsSectionId | undefined;
  readonly paneDialogOpen: boolean;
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
  readonly anyDialogOpen: boolean;
  /** True once any dialog has opened; lets the lazy dialog chunk mount on demand. */
  readonly dialogsEverOpened: boolean;
}

export function useShellDialogs({
  initialSettingsTab,
  paneDialogOpen,
}: ShellDialogsOptions): ShellDialogsController {
  const [newSessionDraft, setNewSessionDraft] = useState<NewSessionDraft>({ nonce: 0, tab: 'new' });
  const [workspaceDialog, setWorkspaceDialog] = useState<WorkspaceDialogState>({
    open: false,
    workspace: null,
  });
  const [worktreeTarget, setWorktreeTarget] = useState<Workspace | null>(null);
  const [settingsDialog, setSettingsDialog] = useState<SettingsDialogState>({
    open: initialSettingsTab !== undefined,
    tab: initialSettingsTab ?? DEFAULT_SETTINGS_SECTION_ID,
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
  const [dialogsEverOpenedState, setDialogsEverOpenedState] = useState(false);

  const anyDialogOpen =
    workspaceDialog.open ||
    paneDialogOpen ||
    worktreeTarget !== null ||
    renameTarget !== null ||
    deleteTarget !== null ||
    settingsDialog.open;

  useEffect(() => {
    if (anyDialogOpen && !dialogsEverOpenedState) setDialogsEverOpenedState(true);
  }, [anyDialogOpen, dialogsEverOpenedState]);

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
    anyDialogOpen,
    // Include the current open state so the first dialog render mounts without
    // waiting for the persisted "ever opened" state update.
    dialogsEverOpened: dialogsEverOpenedState || anyDialogOpen,
  };
}
