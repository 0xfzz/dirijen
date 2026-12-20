import type {
  CreateWorkspaceBody,
  CreateWorktreeBody,
  DeleteWorktreeBody,
  Subworkspace,
  UpdateWorkspaceBody,
  WorkspaceCreateResponse,
  WorkspacesListResponse,
} from '../../contracts/index.ts';
import { enc, type HttpTransport } from '../runtime/http-transport.ts';
import { workspaceDecoder, workspacesDecoder } from '../runtime/wire-core-schemas.ts';
import { decodeVoid } from '../runtime/wire-decode.ts';
import { worktreeCreateDecoder } from '../runtime/wire-feature-schemas.ts';

export interface WorkspaceApi {
  workspaces(): Promise<WorkspacesListResponse>;
  workspace(id: string): Promise<WorkspaceCreateResponse>;
  createWorkspace(body: CreateWorkspaceBody): Promise<WorkspaceCreateResponse>;
  updateWorkspace(id: string, body: UpdateWorkspaceBody): Promise<WorkspaceCreateResponse>;
  deleteWorkspace(id: string): Promise<void>;
  createWorktree(
    workspaceId: string,
    body: CreateWorktreeBody,
  ): Promise<{ workspace: WorkspaceCreateResponse; subworkspace: Subworkspace }>;
  deleteWorktree(workspaceId: string, body: DeleteWorktreeBody): Promise<WorkspaceCreateResponse>;
}

export function createWorkspaceApi(transport: HttpTransport): WorkspaceApi {
  return {
    workspaces: () =>
      transport.call('GET', '/api/workspaces', undefined, undefined, { decode: workspacesDecoder }),
    workspace: (id) =>
      transport.call('GET', `/api/workspaces/${enc(id)}`, undefined, undefined, { decode: workspaceDecoder }),
    createWorkspace: (body) =>
      transport.call('POST', '/api/workspaces', body, undefined, { decode: workspaceDecoder }),
    updateWorkspace: (id, body) =>
      transport.call('PATCH', `/api/workspaces/${enc(id)}`, body, undefined, { decode: workspaceDecoder }),
    deleteWorkspace: (id) =>
      transport.call('DELETE', `/api/workspaces/${enc(id)}`, undefined, undefined, { decode: decodeVoid }),
    createWorktree: (workspaceId, body) =>
      transport.call('POST', `/api/workspaces/${enc(workspaceId)}/worktrees`, body, undefined, {
        decode: worktreeCreateDecoder,
      }),
    deleteWorktree: (workspaceId, body) =>
      transport.call('DELETE', `/api/workspaces/${enc(workspaceId)}/worktrees`, body, undefined, {
        decode: workspaceDecoder,
      }),
  };
}
