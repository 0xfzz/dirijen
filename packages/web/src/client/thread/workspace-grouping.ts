import type { Session, Subworkspace, Workspace } from '../../shared/api.ts';
import { folderName } from '../lib/format.ts';
import { sessionListTitle } from './session-title.ts';

export interface SubworkspaceBucket {
  key: string;
  subworkspace: Subworkspace;
  sessions: Session[];
}

export interface WorkspaceGroup {
  workspace: Workspace;
  subworkspaces: SubworkspaceBucket[];
  /** All matching sessions in this workspace, ordered as received. */
  allSessions: Session[];
  ungroupedSessions: Session[];
  totalCount: number;
  /** True when the workspace spans multiple folders or linked git worktrees. */
  hasMultipleSubworkspaces: boolean;
}

export function normalizeCwdKey(cwd: string): string {
  return cwd.length > 1 && cwd.endsWith('/') ? cwd.slice(0, -1) : cwd;
}

function fallbackSubworkspaces(workspace: Workspace): Subworkspace[] {
  if (workspace.subworkspaces && workspace.subworkspaces.length > 0) {
    return workspace.subworkspaces;
  }
  const folders = workspace.folders.length > 0 ? workspace.folders : [workspace.cwd];
  return folders.map((cwd) => ({
    cwd,
    name: folderName(cwd),
    kind: 'folder',
  }));
}

/**
 * Group conversations cleanly into 2-level workspace sections: each workspace
 * exposes its folders + discovered git worktrees for quick filtering and one
 * flat list of matching conversations with inline folder/branch context.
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

  interface WorkingGroup {
    workspace: Workspace;
    declared: Subworkspace[];
    bySubCwd: Map<string, Session[]>;
    allSessions: Session[];
    ungrouped: Session[];
  }

  const groups = new Map<string, WorkingGroup>();
  const ensureGroup = (ws: Workspace): WorkingGroup => {
    const existing = groups.get(ws.id);
    if (existing) return existing;
    const declared = fallbackSubworkspaces(ws);
    const bySubCwd = new Map<string, Session[]>();
    for (const sub of declared) bySubCwd.set(normalizeCwdKey(sub.cwd), []);
    const created: WorkingGroup = {
      workspace: ws,
      declared,
      bySubCwd,
      allSessions: [],
      ungrouped: [],
    };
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
    const ws: Workspace = workspaceById.get(session.workspaceId) ?? {
      id: session.workspaceId || session.cwd,
      name: folderName(session.cwd),
      cwd: session.cwd,
      folders: [session.cwd],
      createdAt: session.createdAt,
    };

    const subs = fallbackSubworkspaces(ws);
    const sessionCwd = normalizeCwdKey(session.cwd);
    const matchingSub = subs.find((sub) => normalizeCwdKey(sub.cwd) === sessionCwd);

    if (needle !== '') {
      const haystacks = [
        sessionListTitle(session),
        session.adapterId,
        session.cwd,
        ws.name,
        matchingSub?.name ?? '',
        matchingSub?.branch ?? '',
      ];
      if (!haystacks.some((value) => value.toLowerCase().includes(needle))) continue;
    }

    const group = ensureGroup(ws);
    group.allSessions.push(session);
    const bucket = group.bySubCwd.get(sessionCwd);
    if (bucket !== undefined) bucket.push(session);
    else group.ungrouped.push(session);
  }

  const out: WorkspaceGroup[] = [];
  for (const group of groups.values()) {
    const subworkspaces: SubworkspaceBucket[] = [];
    for (const sub of group.declared) {
      const list = group.bySubCwd.get(normalizeCwdKey(sub.cwd)) ?? [];
      if (needle !== '' && list.length === 0) continue;
      subworkspaces.push({
        key: `${group.workspace.id}:${normalizeCwdKey(sub.cwd)}`,
        subworkspace: sub,
        sessions: list,
      });
    }

    const totalCount = group.allSessions.length;
    if (needle !== '' && totalCount === 0) continue;
    if (!includeEmptyWorkspaces && totalCount === 0) continue;

    const hasLinkedWorktree = group.declared.some((sub) => sub.kind === 'worktree');
    const hasMultipleDeclared = group.declared.length > 1;
    const hasMixedUngrouped = group.ungrouped.length > 0 && subworkspaces.length > 0;

    out.push({
      workspace: group.workspace,
      subworkspaces,
      allSessions: group.allSessions,
      ungroupedSessions: group.ungrouped,
      totalCount,
      hasMultipleSubworkspaces: hasLinkedWorktree || hasMultipleDeclared || hasMixedUngrouped,
    });
  }

  return out;
}

/** Find the subworkspace metadata matching a session's `cwd`, if any. */
export function findSessionSubworkspace(
  session: Pick<Session, 'cwd'> | undefined,
  workspace: Workspace | undefined,
): Subworkspace | undefined {
  if (!session || !workspace) return undefined;
  const subs = workspace.subworkspaces ?? fallbackSubworkspaces(workspace);
  const target = normalizeCwdKey(session.cwd);
  return subs.find((sub) => normalizeCwdKey(sub.cwd) === target);
}
