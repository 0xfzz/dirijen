import type { FsDirsResponse, FsFilesResponse, HealthInfo, ServerInfo } from '@dirijen/web-sdk';
import { type HttpTransport, query } from '../runtime/http-transport.ts';

export interface SystemApi {
  health(): Promise<HealthInfo>;
  info(): Promise<ServerInfo>;
  fsDirs(path?: string): Promise<FsDirsResponse>;
  /** Create a folder inside `parent` (defaulting to the server cwd) and return its listing. */
  fsMkdir(opts: { parent?: string; name: string }): Promise<FsDirsResponse>;
  fsFiles(opts: { cwd: string; workspaceId?: string; q?: string; limit?: number }): Promise<FsFilesResponse>;
}

export function createSystemApi(transport: HttpTransport): SystemApi {
  return {
    health: () => transport.call('GET', '/api/health'),
    info: () => transport.call('GET', '/api/info'),
    fsDirs: (path) => transport.call('GET', `/api/fs/dirs${query({ path })}`),
    fsMkdir: (opts) => transport.call('POST', '/api/fs/dirs', opts),
    fsFiles: (opts) =>
      transport.call(
        'GET',
        `/api/fs/files${query({
          cwd: opts.cwd,
          workspaceId: opts.workspaceId,
          q: opts.q,
          limit: opts.limit,
        })}`,
      ),
  };
}
