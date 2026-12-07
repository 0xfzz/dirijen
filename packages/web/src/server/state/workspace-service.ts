/**
 * Folderless workspace registry (`{ id, name, createdAt }`).
 *
 * Workspaces are purely logical containers that own sessions; working
 * directories (`cwd`) belong strictly to each session.
 */

import type { Workspace, WorkspacePane } from '@dirijen/web-sdk';
import { HttpError } from '../http.ts';
import { clonePane, normalizePaneRecord, normalizePaneSettings } from './pane-service.ts';

export interface WorkspaceRecord {
  id: string;
  name: string;
  createdAt: number;
  panes?: WorkspacePane[];
}

function normalizeWorkspacePanes(
  rawPanes: readonly WorkspacePane[],
  allowedSessionIds?: ReadonlySet<string>,
): WorkspacePane[] {
  const seenPaneIds = new Set<string>();
  const out: WorkspacePane[] = [];
  for (const raw of rawPanes) {
    if (!raw || typeof raw !== 'object') continue;
    const normalized = normalizePaneRecord(raw, allowedSessionIds);
    if (seenPaneIds.has(normalized.id)) {
      throw new HttpError(400, 'INVALID_BODY', `duplicate pane id '${normalized.id}'`);
    }
    seenPaneIds.add(normalized.id);
    out.push(normalized);
  }
  return out;
}

export function toPublicWorkspace(stored: WorkspaceRecord): Workspace {
  return {
    id: stored.id,
    name: stored.name,
    createdAt: stored.createdAt,
    ...(stored.panes && stored.panes.length > 0 ? { panes: stored.panes.map(clonePane) } : {}),
  };
}

export interface WorkspaceRegistry {
  readonly map: Map<string, WorkspaceRecord>;
  seedFromLoaded(records: ReadonlyArray<WorkspaceRecord>): void;
  listWorkspaces(): Workspace[];
  getWorkspace(id: string): Workspace;
  requireWorkspaceRecord(id: string): WorkspaceRecord;
  createWorkspace(input: { name: string }): Promise<Workspace>;
  updateWorkspace(
    id: string,
    input: { name?: string; panes?: WorkspacePane[]; allowedSessionIds?: ReadonlySet<string> },
  ): Promise<Workspace>;
  removeSessionFromPanes(sessionId: string): boolean;
  deleteWorkspace(id: string): Promise<void>;
}

export function createWorkspaceRegistry(hooks: {
  persist: () => Promise<void>;
  onWorkspaceDeleted: (workspaceId: string) => void;
}): WorkspaceRegistry {
  const workspaces = new Map<string, WorkspaceRecord>();
  let wsCounter = 0;

  const nextWorkspaceId = (): string => {
    let candidate: string;
    do {
      wsCounter += 1;
      candidate = `ws_${wsCounter}`;
    } while (workspaces.has(candidate));
    return candidate;
  };

  const requireWorkspaceRecord = (id: string): WorkspaceRecord => {
    const trimmed = id.trim();
    const ws = workspaces.get(trimmed);
    if (!ws) throw new HttpError(404, 'WORKSPACE_NOT_FOUND', `no workspace '${trimmed}'`);
    return ws;
  };

  return {
    map: workspaces,

    seedFromLoaded(records) {
      workspaces.clear();
      wsCounter = 0;
      for (const raw of records) {
        if (!raw || typeof raw.id !== 'string' || raw.id.trim() === '') continue;
        const suffix = Number(raw.id.split('_').pop());
        if (Number.isFinite(suffix) && suffix > wsCounter) wsCounter = suffix;
        const name = typeof raw.name === 'string' && raw.name.trim() !== '' ? raw.name.trim() : raw.id;
        const createdAt = typeof raw.createdAt === 'number' ? raw.createdAt : Date.now();
        let panes: WorkspacePane[] | undefined;
        if (Array.isArray(raw.panes) && raw.panes.length > 0) {
          try {
            const normalized = normalizeWorkspacePanes(raw.panes);
            if (normalized.length > 0) panes = normalized;
          } catch {
            panes = undefined;
          }
        }
        workspaces.set(raw.id, {
          id: raw.id,
          name,
          createdAt,
          ...(panes !== undefined ? { panes } : {}),
        });
      }
    },

    listWorkspaces() {
      return [...workspaces.values()].map(toPublicWorkspace);
    },

    getWorkspace(id) {
      return toPublicWorkspace(requireWorkspaceRecord(id));
    },

    requireWorkspaceRecord,

    async createWorkspace(input) {
      const name = input.name.trim();
      if (name === '') {
        throw new HttpError(400, 'INVALID_BODY', "workspace requires a non-empty 'name'");
      }
      const ws: WorkspaceRecord = {
        id: nextWorkspaceId(),
        name,
        createdAt: Date.now(),
      };
      workspaces.set(ws.id, ws);
      await hooks.persist();
      return toPublicWorkspace(ws);
    },

    async updateWorkspace(id, input) {
      const ws = requireWorkspaceRecord(id);
      if (input.name !== undefined) {
        const trimmed = input.name.trim();
        if (trimmed === '') {
          throw new HttpError(400, 'INVALID_BODY', 'workspace name must be non-empty');
        }
        ws.name = trimmed;
      }
      if (input.panes !== undefined) {
        const normalized = normalizeWorkspacePanes(input.panes, input.allowedSessionIds);
        if (normalized.length > 0) {
          ws.panes = normalized;
        } else {
          delete ws.panes;
        }
      }
      await hooks.persist();
      return toPublicWorkspace(ws);
    },

    removeSessionFromPanes(sessionId) {
      let changed = false;
      for (const ws of workspaces.values()) {
        if (!ws.panes || ws.panes.length === 0) continue;
        let wsChanged = false;
        const nextPanes = ws.panes.map((pane) => {
          if (!pane.sessionIds.includes(sessionId)) return pane;
          wsChanged = true;
          const remaining = pane.sessionIds.filter((id) => id !== sessionId);
          const nextSettings = normalizePaneSettings(pane.settings, remaining);
          return {
            id: pane.id,
            name: pane.name,
            sessionIds: remaining,
            createdAt: pane.createdAt,
            ...(nextSettings !== undefined ? { settings: nextSettings } : {}),
          };
        });
        if (wsChanged) {
          ws.panes = nextPanes;
          changed = true;
        }
      }
      return changed;
    },

    async deleteWorkspace(id) {
      const trimmed = id.trim();
      if (!workspaces.delete(trimmed)) {
        throw new HttpError(404, 'WORKSPACE_NOT_FOUND', `no workspace '${trimmed}'`);
      }
      hooks.onWorkspaceDeleted(trimmed);
      await hooks.persist();
    },
  };
}
