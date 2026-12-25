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
import { apiCall } from './call.ts';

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
      apiCall(transport, { method: 'GET', path: '/api/workspaces', decode: workspacesDecoder }),
    workspace: (id) =>
      apiCall(transport, {
        method: 'GET',
        path: `/api/workspaces/${enc(id)}`,
        decode: workspaceDecoder,
      }),
    createWorkspace: (body) =>
      apiCall(transport, { method: 'POST', path: '/api/workspaces', body, decode: workspaceDecoder }),
    updateWorkspace: (id, body) =>
      apiCall(transport, {
        method: 'PATCH',
        path: `/api/workspaces/${enc(id)}`,
        body,
        decode: workspaceDecoder,
      }),
    deleteWorkspace: (id) =>
      apiCall(transport, { method: 'DELETE', path: `/api/workspaces/${enc(id)}`, decode: decodeVoid }),
    createWorktree: (workspaceId, body) =>
      apiCall(transport, {
        method: 'POST',
        path: `/api/workspaces/${enc(workspaceId)}/worktrees`,
        body,
        decode: worktreeCreateDecoder,
      }),
    deleteWorktree: (workspaceId, body) =>
      apiCall(transport, {
        method: 'DELETE',
        path: `/api/workspaces/${enc(workspaceId)}/worktrees`,
        body,
        decode: workspaceDecoder,
      }),
  };
}
