import type { Session, Workspace } from '../../shared/api.ts';
import { sessionListTitle } from './session-title.ts';

export interface WorkspaceGroup {
  workspace: Workspace;
  /** All matching sessions in this workspace, ordered as received. */
  allSessions: Session[];
  totalCount: number;
  /** True when sessions inside this workspace span more than one working folder. */
  hasMultipleFolders: boolean;
}

export function normalizeCwdKey(cwd: string): string {
  return cwd.length > 1 && cwd.endsWith('/') ? cwd.slice(0, -1) : cwd;
}

/**
 * Group conversations strictly by their owning Workspace container. Sessions
 * must always belong to an explicit workspace and are never orphaned.
 */
export function groupSessionsByWorkspace(
  sessions: readonly Session[],
  workspaces: readonly Workspace[],
  query: string,
  includeEmptyWorkspaces: boolean,
  focusedWorkspaceId?: string | null,
): WorkspaceGroup[] {
  const needle = query.trim().toLowerCase();
  const workspaceById = new Map<string, Workspace>();
  for (const ws of workspaces) workspaceById.set(ws.id, ws);

  const groups = new Map<string, { workspace: Workspace; sessions: Session[]; folders: Set<string> }>();
  const ensureGroup = (ws: Workspace) => {
    const existing = groups.get(ws.id);
    if (existing) return existing;
    const created = { workspace: ws, sessions: [] as Session[], folders: new Set<string>() };
    groups.set(ws.id, created);
    return created;
  };

  if (includeEmptyWorkspaces && needle === '') {
    for (const ws of workspaces) {
      if (focusedWorkspaceId && ws.id !== focusedWorkspaceId) continue;
      ensureGroup(ws);
    }
  }

  for (const session of sessions) {
    if (focusedWorkspaceId && session.workspaceId !== focusedWorkspaceId) continue;
    const ws = workspaceById.get(session.workspaceId);
    if (!ws) continue;

    if (needle !== '') {
      const haystacks = [sessionListTitle(session), session.adapterId, session.cwd, ws.name];
      if (!haystacks.some((value) => value.toLowerCase().includes(needle))) continue;
    }

    const group = ensureGroup(ws);
    group.sessions.push(session);
    if (session.cwd.trim() !== '') {
      group.folders.add(normalizeCwdKey(session.cwd));
    }
  }

  const out: WorkspaceGroup[] = [];
  for (const group of groups.values()) {
    const totalCount = group.sessions.length;
    if (needle !== '' && totalCount === 0) continue;
    if (!includeEmptyWorkspaces && totalCount === 0) continue;

    out.push({
      workspace: group.workspace,
      allSessions: group.sessions,
      totalCount,
      hasMultipleFolders: group.folders.size > 1,
    });
  }

  return out;
}
