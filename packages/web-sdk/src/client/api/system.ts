import type {
  FsDirsResponse,
  FsFilesResponse,
  HealthInfo,
  OpenUiConfig,
  PanesListResponse,
  ServerInfo,
  SessionsListResponse,
  UpdateOpenUiConfigBody,
  WorkspacesListResponse,
} from '../../contracts/index.ts';
import type { HttpTransport } from '../runtime/http-transport.ts';
import { fsDirsDecoder, fsFilesDecoder, healthDecoder } from '../runtime/wire-core-schemas.ts';
import { bootstrapDecoder, openUiConfigDecoder, serverInfoDecoder } from '../runtime/wire-feature-schemas.ts';
import { apiCall } from './call.ts';

/** `GET /api/bootstrap` — the boot snapshot, each part exactly as its own endpoint returns it. */
export interface BootstrapResponse {
  info: ServerInfo;
  sessions: SessionsListResponse;
  workspaces: WorkspacesListResponse;
  panes: PanesListResponse;
}

export interface SystemApi {
  health(): Promise<HealthInfo>;
  info(): Promise<ServerInfo>;
  bootstrap(): Promise<BootstrapResponse>;
  fsDirs(path?: string): Promise<FsDirsResponse>;
  /** Create a folder inside `parent` (defaulting to the server cwd) and return its listing. */
  fsMkdir(opts: { parent?: string; name: string }): Promise<FsDirsResponse>;
  fsFiles(opts: {
    cwd: string;
    workspaceId?: string;
    q?: string;
    limit?: number;
    includeDirs?: boolean;
  }): Promise<FsFilesResponse>;
  openUiConfig(): Promise<OpenUiConfig>;
  setOpenUiConfig(body: UpdateOpenUiConfigBody): Promise<OpenUiConfig>;
}

export function createSystemApi(transport: HttpTransport): SystemApi {
  return {
    health: () => apiCall(transport, { method: 'GET', path: '/api/health', decode: healthDecoder }),
    info: () => apiCall(transport, { method: 'GET', path: '/api/info', decode: serverInfoDecoder }),
    bootstrap: () => apiCall(transport, { method: 'GET', path: '/api/bootstrap', decode: bootstrapDecoder }),
    fsDirs: (path) =>
      apiCall(transport, {
        method: 'GET',
        path: '/api/fs/dirs',
        query: { path },
        decode: fsDirsDecoder,
      }),
    fsMkdir: (opts) =>
      apiCall(transport, {
        method: 'POST',
        path: '/api/fs/dirs',
        body: opts,
        decode: fsDirsDecoder,
      }),
    fsFiles: (opts) =>
      apiCall(transport, {
        method: 'GET',
        path: '/api/fs/files',
        query: {
          cwd: opts.cwd,
          workspaceId: opts.workspaceId,
          q: opts.q,
          limit: opts.limit,
          includeDirs: opts.includeDirs,
        },
        decode: fsFilesDecoder,
      }),
    openUiConfig: () =>
      apiCall(transport, { method: 'GET', path: '/api/settings/openui', decode: openUiConfigDecoder }),
    setOpenUiConfig: (body) =>
      apiCall(transport, {
        method: 'PUT',
        path: '/api/settings/openui',
        body,
        decode: openUiConfigDecoder,
      }),
  };
}
