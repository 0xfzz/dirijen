import type { Pane, Session, Workspace } from '@dirijen/web-sdk';
import { sessionListTitle } from './session-title.ts';

export interface TopLevelPaneEntry {
  readonly pane: Pane;
  readonly sessions: ReadonlyArray<{
    readonly session: Session;
    readonly workspace: Workspace;
    readonly workspaceName: string;
  }>;
}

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
 * always remain inside their Workspace and open independently when clicked there.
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

/**
 * Builds top-level cross-workspace Pane entries paired with each assigned
 * session and its owning workspace name.
 */
export function groupTopLevelPanes(
  panes: readonly Pane[],
  sessions: readonly Session[],
  workspaces: readonly Workspace[],
  query: string,
): TopLevelPaneEntry[] {
  const needle = query.trim().toLowerCase();
  const sessionById = new Map<string, Session>();
  for (const s of sessions) sessionById.set(s.id, s);
  const workspaceById = new Map<string, Workspace>();
  for (const ws of workspaces) workspaceById.set(ws.id, ws);

  const out: TopLevelPaneEntry[] = [];
  for (const pane of panes) {
    const resolved: Array<{ session: Session; workspace: Workspace; workspaceName: string }> = [];
    for (const sid of pane.sessionIds) {
      const match = sessionById.get(sid);
      if (!match) continue;
      const workspace = workspaceById.get(match.workspaceId) ?? {
        id: match.workspaceId,
        name: 'Workspace',
        createdAt: 0,
      };
      resolved.push({
        session: match,
        workspace,
        workspaceName: workspace.name,
      });
    }

    if (needle !== '') {
      const matchesPane = pane.name.toLowerCase().includes(needle);
      const matchesMember = resolved.some(
        ({ session, workspaceName }) =>
          sessionListTitle(session).toLowerCase().includes(needle) ||
          workspaceName.toLowerCase().includes(needle) ||
          session.adapterId.toLowerCase().includes(needle),
      );
      if (!matchesPane && !matchesMember) continue;
    }

    out.push({ pane, sessions: resolved });
  }
  return out;
}
