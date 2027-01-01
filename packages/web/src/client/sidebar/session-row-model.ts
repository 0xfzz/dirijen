/**
 * Pure view-model derivations for one sidebar session row.
 *
 * Keeps title/time/subtitle/menu capability decisions testable without React
 * while `session-row.tsx` stays a thin composition of display, drag, and menu.
 */
import type { Session, Workspace } from '@dirijen/web-sdk';
import { folderName, formatRelativeTime } from '@dirijen/web-sdk/ui/format';
import type { DraggedSessionPayload } from './session-drag.ts';
import { sessionKnownTitle, sessionListTitle, sessionStateLabel } from './session-title.ts';

export interface SessionRowViewInput {
  readonly session: Session;
  readonly workspace: Workspace;
  readonly harnessLabel: string;
  readonly workspaces: readonly Workspace[];
  readonly subLabelOverride?: string | undefined;
  readonly canMove: boolean;
  readonly canAssignToPane: boolean;
  readonly canCreatePane: boolean;
  readonly now?: number | undefined;
}

export interface SessionRowViewModel {
  readonly title: string;
  readonly time: string;
  readonly subLabel: string;
  readonly stateWord: string | null;
  readonly tooltipSummary: string;
  readonly otherWorkspaces: readonly Workspace[];
  readonly canDrag: boolean;
  readonly canGroupToPane: boolean;
}

export function buildSessionRowViewModel(input: SessionRowViewInput): SessionRowViewModel {
  const { session, workspace, harnessLabel, workspaces } = input;
  const title = sessionListTitle(session);
  const time = formatRelativeTime(session.updatedAt ?? session.createdAt, input.now);
  const stateWord = session.state !== 'idle' ? sessionStateLabel(session.state) : null;
  const subLabel = input.subLabelOverride ?? folderName(session.cwd);
  const tooltipSummary = [title, harnessLabel, stateWord, session.cwd.trim() !== '' ? session.cwd : null]
    .filter((part): part is string => part !== null)
    .join(' · ');
  return {
    title,
    time,
    subLabel,
    stateWord,
    tooltipSummary,
    otherWorkspaces: input.canMove ? workspaces.filter((candidate) => candidate.id !== workspace.id) : [],
    canDrag: input.canMove,
    canGroupToPane: input.canAssignToPane || input.canCreatePane,
  };
}

/** The words a row shows for its pending delegations, in either direction. */
export function delegationRowLabels(
  sent: number,
  fromTitle: string | null,
): { readonly sent: string | null; readonly from: string | null } {
  return {
    sent: sent > 0 ? `${sent} delegated` : null,
    from: fromTitle === null ? null : `from ${fromTitle}`,
  };
}

export function sessionDragPayload(session: Session, workspace: Workspace): DraggedSessionPayload {
  const knownTitle = sessionKnownTitle(session);
  return {
    sessionId: session.id,
    sourceWorkspaceId: workspace.id,
    adapterId: session.adapterId,
    cwd: session.cwd,
    ...(session.archived === true ? { archived: true } : {}),
    ...(knownTitle !== undefined ? { title: knownTitle } : {}),
  };
}
