/**
 * Workspace registry and linked git-worktree folder mapping service.
 */

import { basename, resolve } from 'node:path';
import type { Subworkspace, Workspace } from '../../shared/api.ts';
import {
  type DiscoveredWorktree,
  inspectGitWorktreesMemoized,
  resolveWorkspaceSubworkspaces,
  type WorktreeMemo,
} from '../git-worktree.ts';
import { HttpError } from '../http.ts';

export interface WorkspaceRecord {
  id: string;
  name: string;
  cwd: string;
  folders: string[];
  createdAt: number;
  auto?: boolean;
}

export function defaultFolderName(cwd: string): string {
  return basename(cwd) || cwd;
}

export function normalizeFolderList(primaryCwd?: string, folders?: readonly string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const add = (candidate: string | undefined): void => {
    if (!candidate) return;
    const trimmed = candidate.trim();
    if (trimmed === '') return;
    const normalized = resolve(trimmed);
    if (seen.has(normalized)) return;
    seen.add(normalized);
    out.push(normalized);
  };
  add(primaryCwd);
  if (folders) {
    for (const folder of folders) add(folder);
  }
  return out;
}

export function toPublicWorkspace(stored: WorkspaceRecord, subworkspaces?: Subworkspace[]): Workspace {
  return {
    id: stored.id,
    name: stored.name,
    cwd: stored.cwd,
    folders: [...stored.folders],
    ...(subworkspaces !== undefined ? { subworkspaces } : {}),
    ...(stored.auto ? { isAuto: true } : {}),
    createdAt: stored.createdAt,
  };
}

export interface WorkspaceRegistry {
  readonly map: Map<string, WorkspaceRecord>;
  readonly repoRootByDir: Map<string, string>;
  seedFromLoaded(
    records: ReadonlyArray<Partial<WorkspaceRecord> & { id: string; cwd: string }>,
  ): Promise<void>;
  indexDirWorktrees(dir: string, memo?: WorktreeMemo): Promise<void>;
  indexWorkspaceWorktrees(ws: WorkspaceRecord, memo?: WorktreeMemo): Promise<Subworkspace[]>;
  getOrCreateForCwdSync(
    cwd: string,
    name?: string,
    auto?: boolean,
  ): { ws: WorkspaceRecord; created: boolean };
  pruneRedundantAutoWorkspaces(): void;
  listWorkspaces(): Workspace[];
  resolveWorkspaces(): Promise<Workspace[]>;
  getWorkspace(id: string): Workspace;
  resolveWorkspace(id: string): Promise<Workspace>;
  ensureWorkspace(cwd: string, name?: string): Promise<Workspace>;
  createWorkspace(input: { cwd?: string; folders?: string[]; name?: string }): Promise<Workspace>;
  updateWorkspace(id: string, input: { name?: string; cwd?: string; folders?: string[] }): Promise<Workspace>;
  deleteWorkspace(id: string): Promise<void>;
}

export function createWorkspaceRegistry(hooks: {
  persist: () => Promise<void>;
  clearWorkspaceAssignment: (workspaceId: string) => void;
}): WorkspaceRegistry {
  const workspaces = new Map<string, WorkspaceRecord>();
  // Cached git repo roots keyed by normalized directory path so sync `decorateSession`
  // maps linked git worktrees back to their parent workspace without spawning git.
  const repoRootByDir = new Map<string, string>();
  let wsCounter = 0;

  const recordWorktrees = (list: DiscoveredWorktree[]): void => {
    for (const wt of list) repoRootByDir.set(wt.cwd, wt.repoRoot);
  };

  const indexDirWorktrees = async (dir: string, memo: WorktreeMemo = new Map()): Promise<void> => {
    recordWorktrees(await inspectGitWorktreesMemoized(dir, memo));
  };

  const indexWorkspaceWorktrees = async (
    ws: WorkspaceRecord,
    memo: WorktreeMemo = new Map(),
  ): Promise<Subworkspace[]> => {
    const subs = await resolveWorkspaceSubworkspaces(ws.folders, memo);
    for (const sub of subs) {
      if (sub.repoRoot) repoRootByDir.set(sub.cwd, sub.repoRoot);
    }
    return subs;
  };

  const orderedWorkspacesForMatch = (): WorkspaceRecord[] => {
    const all = [...workspaces.values()];
    const explicit = all.filter((w) => !w.auto).reverse();
    const auto = all.filter((w) => w.auto);
    return [...explicit, ...auto];
  };

  const findWorkspaceForCwdSync = (cwd: string): WorkspaceRecord | undefined => {
    const normalized = resolve(cwd);
    const candidates = orderedWorkspacesForMatch();

    const exact = candidates.find((w) => w.folders.includes(normalized));
    if (exact) return exact;

    const targetRepo = repoRootByDir.get(normalized);
    if (targetRepo) {
      const byWorktree = candidates.find((w) =>
        w.folders.some((folder) => folder === targetRepo || repoRootByDir.get(folder) === targetRepo),
      );
      if (byWorktree) return byWorktree;
    }

    return undefined;
  };

  const pruneRedundantAutoWorkspaces = (): void => {
    const explicitFolders = new Set<string>();
    const explicitRepos = new Set<string>();
    for (const ws of workspaces.values()) {
      if (ws.auto) continue;
      for (const folder of ws.folders) {
        explicitFolders.add(folder);
        const repo = repoRootByDir.get(folder);
        if (repo) explicitRepos.add(repo);
      }
    }
    for (const [id, ws] of workspaces) {
      if (!ws.auto) continue;
      const absorbed = ws.folders.every((folder) => {
        if (explicitFolders.has(folder)) return true;
        const repo = repoRootByDir.get(folder);
        return repo !== undefined && explicitRepos.has(repo);
      });
      if (!absorbed) continue;
      hooks.clearWorkspaceAssignment(id);
      workspaces.delete(id);
    }
  };

  const getOrCreateForCwdSync = (
    cwd: string,
    name?: string,
    auto = true,
  ): { ws: WorkspaceRecord; created: boolean } => {
    const normalized = resolve(cwd);
    const existing = findWorkspaceForCwdSync(normalized);
    if (existing) return { ws: existing, created: false };
    wsCounter += 1;
    const ws: WorkspaceRecord = {
      id: `ws_${wsCounter}`,
      name: name ?? defaultFolderName(normalized),
      cwd: normalized,
      folders: [normalized],
      createdAt: Date.now(),
      ...(auto ? { auto: true } : {}),
    };
    workspaces.set(ws.id, ws);
    return { ws, created: true };
  };

  return {
    map: workspaces,
    repoRootByDir,
    indexDirWorktrees,
    indexWorkspaceWorktrees,
    getOrCreateForCwdSync,
    pruneRedundantAutoWorkspaces,

    async seedFromLoaded(records) {
      for (const raw of records) {
        const folders = normalizeFolderList(raw.cwd, raw.folders);
        const primary = folders[0] ?? resolve(raw.cwd);
        const stored: WorkspaceRecord = {
          id: raw.id,
          name: raw.name ?? defaultFolderName(primary),
          cwd: primary,
          folders: folders.length > 0 ? folders : [primary],
          createdAt: raw.createdAt ?? Date.now(),
          ...(raw.auto ? { auto: true } : {}),
        };
        workspaces.set(stored.id, stored);
        const match = /^ws_(\d+)$/.exec(stored.id);
        if (match) wsCounter = Math.max(wsCounter, Number(match[1]));
      }
      if (workspaces.size > 0) {
        const memo: WorktreeMemo = new Map();
        await Promise.all([...workspaces.values()].map((ws) => indexWorkspaceWorktrees(ws, memo)));
      }
    },

    listWorkspaces: () => [...workspaces.values()].map((ws) => toPublicWorkspace(ws)),

    async resolveWorkspaces() {
      const memo: WorktreeMemo = new Map();
      return Promise.all(
        [...workspaces.values()].map(async (ws) =>
          toPublicWorkspace(ws, await indexWorkspaceWorktrees(ws, memo)),
        ),
      );
    },

    getWorkspace(id) {
      const ws = workspaces.get(id);
      if (!ws) throw new HttpError(404, 'WORKSPACE_NOT_FOUND', `no workspace '${id}'`);
      return toPublicWorkspace(ws);
    },

    async resolveWorkspace(id) {
      const ws = workspaces.get(id);
      if (!ws) throw new HttpError(404, 'WORKSPACE_NOT_FOUND', `no workspace '${id}'`);
      return toPublicWorkspace(ws, await indexWorkspaceWorktrees(ws));
    },

    async ensureWorkspace(cwd, name) {
      await indexDirWorktrees(cwd);
      const { ws, created } = getOrCreateForCwdSync(cwd, name, name === undefined);
      if (created) await hooks.persist();
      return toPublicWorkspace(ws, await indexWorkspaceWorktrees(ws));
    },

    async createWorkspace(input) {
      const folders = normalizeFolderList(input.cwd, input.folders);
      const [primary] = folders;
      if (!primary) {
        throw new HttpError(400, 'INVALID_BODY', 'workspace requires at least one folder path');
      }
      const trimmedName = input.name?.trim();
      wsCounter += 1;
      const ws: WorkspaceRecord = {
        id: `ws_${wsCounter}`,
        name: trimmedName && trimmedName !== '' ? trimmedName : defaultFolderName(primary),
        cwd: primary,
        folders,
        createdAt: Date.now(),
      };
      workspaces.set(ws.id, ws);
      const subs = await indexWorkspaceWorktrees(ws);
      pruneRedundantAutoWorkspaces();
      await hooks.persist();
      return toPublicWorkspace(ws, subs);
    },

    async updateWorkspace(id, input) {
      const ws = workspaces.get(id);
      if (!ws) throw new HttpError(404, 'WORKSPACE_NOT_FOUND', `no workspace '${id}'`);
      let changed = false;

      if (input.folders !== undefined || input.cwd !== undefined) {
        const nextFolders = normalizeFolderList(input.cwd ?? ws.cwd, input.folders ?? ws.folders);
        const [nextPrimary] = nextFolders;
        if (!nextPrimary) {
          throw new HttpError(400, 'INVALID_BODY', 'workspace must keep at least one folder');
        }
        ws.folders = nextFolders;
        ws.cwd = nextPrimary;
        changed = true;
      }

      if (input.name !== undefined) {
        const trimmed = input.name.trim();
        if (trimmed === '') {
          throw new HttpError(400, 'INVALID_BODY', 'workspace name cannot be empty');
        }
        ws.name = trimmed;
        changed = true;
      }

      if (changed) delete ws.auto;

      const subs = await indexWorkspaceWorktrees(ws);
      if (changed) {
        pruneRedundantAutoWorkspaces();
        await hooks.persist();
      }
      return toPublicWorkspace(ws, subs);
    },

    async deleteWorkspace(id) {
      if (!workspaces.delete(id)) {
        throw new HttpError(404, 'WORKSPACE_NOT_FOUND', `no workspace '${id}'`);
      }
      hooks.clearWorkspaceAssignment(id);
      await hooks.persist();
    },
  };
}
