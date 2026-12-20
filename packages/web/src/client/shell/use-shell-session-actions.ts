/**
 * Session creation, archive, workspace move, and onboarding wiring for the
 * app shell.
 */

import type { Session, Workspace } from '@dirijen/web-sdk';
import type { WireClient } from '@dirijen/web-sdk/client';
import { useToast } from '@dirijen/web-sdk/ui';
import { type Dispatch, type SetStateAction, useCallback, useMemo } from 'react';
import type { SessionsState } from '../hooks/use-sessions.ts';
import { forgetSessionTitle, sessionListTitle } from '../sidebar/session-title.ts';
import { toggleSessionArchive } from '../thread/controls/archive.ts';
import { refusalOf } from '../thread/controls/refusal.tsx';
import type { NewSessionDraft, OnboardingProps } from '../thread/onboarding-state.tsx';
import type { SettingsDialogState } from './use-shell-dialogs.ts';

export interface ShellSessionActionsOptions {
  readonly client: WireClient;
  readonly sessionsState: SessionsState;
  readonly allSessions: readonly Session[];
  readonly compact: boolean;
  readonly onSelect: (sessionId: string | null) => void;
  readonly setSessionsOpen: (open: boolean) => void;
  readonly newSessionDraft: NewSessionDraft;
  readonly setNewSessionDraft: Dispatch<SetStateAction<NewSessionDraft>>;
  readonly setWorktreeTarget: (target: Workspace | null) => void;
  readonly setSettingsDialog: (next: SettingsDialogState) => void;
}

export interface ShellSessionActions {
  readonly openNewSession: (tab?: 'new' | 'resume', cwd?: string, workspaceId?: string) => void;
  readonly archiveSession: (target: Session) => void;
  readonly moveSessionToWorkspace: (sessionId: string, targetWorkspaceId: string) => void;
  readonly onboarding: OnboardingProps;
}

export function useShellSessionActions({
  client,
  sessionsState,
  allSessions,
  compact,
  onSelect,
  setSessionsOpen,
  newSessionDraft,
  setNewSessionDraft,
  setWorktreeTarget,
  setSettingsDialog,
}: ShellSessionActionsOptions): ShellSessionActions {
  const toast = useToast();

  const recentFolders = useMemo(() => {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const candidate of [sessionsState.serverCwd, ...allSessions.map((s) => s.cwd)]) {
      if (!candidate || candidate.trim() === '' || seen.has(candidate)) continue;
      seen.add(candidate);
      out.push(candidate);
    }
    return out;
  }, [allSessions, sessionsState.serverCwd]);

  const openNewSession = useCallback(
    (tab: 'new' | 'resume' = 'new', cwd?: string, workspaceId?: string) => {
      setNewSessionDraft((prev) => ({
        nonce: prev.nonce + 1,
        tab,
        cwd,
        workspaceId,
      }));
      onSelect(null);
      if (compact) setSessionsOpen(false);
    },
    [compact, onSelect, setSessionsOpen, setNewSessionDraft],
  );

  const archiveSession = useCallback(
    (target: Session) => {
      void toggleSessionArchive(client, target)
        .then((toggled) => {
          sessionsState.upsertSession(toggled.session);
          toast.push(toggled.note, 'success');
        })
        .catch((error: unknown) => {
          toast.push(refusalOf(error).message, 'destructive');
        });
    },
    [client, sessionsState.upsertSession, toast],
  );

  const moveSessionToWorkspace = useCallback(
    (sessionId: string, targetWorkspaceId: string) => {
      const targetSession = allSessions.find((candidate) => candidate.id === sessionId);
      const targetWs = sessionsState.workspaces.find((candidate) => candidate.id === targetWorkspaceId);
      if (!targetSession || !targetWs || targetSession.workspaceId === targetWs.id) return;

      sessionsState.upsertSession({ ...targetSession, workspaceId: targetWs.id });
      void client
        .setWorkspace(targetSession.id, { workspaceId: targetWs.id })
        .then((updated) => {
          sessionsState.upsertSession(updated);
          toast.push(`Moved “${sessionListTitle(updated)}” to “${targetWs.name}”.`, 'success');
        })
        .catch((error: unknown) => {
          sessionsState.upsertSession(targetSession);
          toast.push(refusalOf(error).message, 'destructive');
        });
    },
    [allSessions, client, sessionsState, toast],
  );

  const onboarding: OnboardingProps = {
    adapters: sessionsState.adapters,
    sessions: sessionsState.sessions as Session[],
    workspaces: sessionsState.workspaces,
    serverCwd: sessionsState.serverCwd,
    recentFolders,
    refreshing: sessionsState.loading,
    onRefresh: sessionsState.refresh,
    draft: newSessionDraft,
    onSelectSession: onSelect,
    onWorkspaceCreated: (created: Workspace) => {
      sessionsState.upsertWorkspace(created);
    },
    onCreateWorktree: (target: Workspace) => setWorktreeTarget(target),
    onManageHarnesses: () => {
      if (compact) setSessionsOpen(false);
      setSettingsDialog({ open: true, tab: 'harnesses' });
    },
    onSessionCreated: (created: Session) => {
      forgetSessionTitle(created.id);
      sessionsState.upsertSession(created);
      void client
        .workspaces()
        .then((spaces) => {
          for (const space of spaces) sessionsState.upsertWorkspace(space);
        })
        .catch(() => {});
      onSelect(created.id);
      if (compact) setSessionsOpen(false);
    },
  };

  return { openNewSession, archiveSession, moveSessionToWorkspace, onboarding };
}
