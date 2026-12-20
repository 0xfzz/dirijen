import type {
  FsDirsResponse,
  FsFilesResponse,
  HealthInfo,
  PanesListResponse,
  ServerInfo,
  SessionsListResponse,
  WorkspacesListResponse,
} from '../../contracts/index.ts';
import { type HttpTransport, query } from '../runtime/http-transport.ts';
import { fsDirsDecoder, fsFilesDecoder, healthDecoder } from '../runtime/wire-core-schemas.ts';
import { bootstrapDecoder, serverInfoDecoder } from '../runtime/wire-feature-schemas.ts';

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
}

export function createSystemApi(transport: HttpTransport): SystemApi {
  return {
    health: () => transport.call('GET', '/api/health', undefined, undefined, { decode: healthDecoder }),
    info: () => transport.call('GET', '/api/info', undefined, undefined, { decode: serverInfoDecoder }),
    bootstrap: () =>
      transport.call('GET', '/api/bootstrap', undefined, undefined, { decode: bootstrapDecoder }),
    fsDirs: (path) =>
      transport.call('GET', `/api/fs/dirs${query({ path })}`, undefined, undefined, {
        decode: fsDirsDecoder,
      }),
    fsMkdir: (opts) => transport.call('POST', '/api/fs/dirs', opts, undefined, { decode: fsDirsDecoder }),
    fsFiles: (opts) =>
      transport.call(
        'GET',
        `/api/fs/files${query({
          cwd: opts.cwd,
          workspaceId: opts.workspaceId,
          q: opts.q,
          limit: opts.limit,
          includeDirs: opts.includeDirs,
        })}`,
        undefined,
        undefined,
        { decode: fsFilesDecoder },
      ),
  };
}
