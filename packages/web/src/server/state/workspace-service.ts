/**
 * Folderless workspace registry (`{ id, name, createdAt }`).
 *
 * Workspaces are purely logical containers that own sessions; working
 * directories (`cwd`) belong strictly to each session.
 */

import type { Workspace } from '../../shared/api.ts';
import { HttpError } from '../http.ts';

export interface WorkspaceRecord {
  id: string;
  name: string;
  createdAt: number;
}

export function toPublicWorkspace(stored: WorkspaceRecord): Workspace {
  return {
    id: stored.id,
    name: stored.name,
    createdAt: stored.createdAt,
  };
}

export interface WorkspaceRegistry {
  readonly map: Map<string, WorkspaceRecord>;
  seedFromLoaded(records: ReadonlyArray<WorkspaceRecord>): void;
  listWorkspaces(): Workspace[];
  getWorkspace(id: string): Workspace;
  requireWorkspaceRecord(id: string): WorkspaceRecord;
  createWorkspace(input: { name: string }): Promise<Workspace>;
  updateWorkspace(id: string, input: { name?: string }): Promise<Workspace>;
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
        workspaces.set(raw.id, { id: raw.id, name, createdAt });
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
      await hooks.persist();
      return toPublicWorkspace(ws);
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
