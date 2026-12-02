import type { FsDirsResponse, FsFilesResponse, HealthInfo, ServerInfo } from '../../../shared/api.ts';
import { type HttpTransport, query } from '../http-transport.ts';

export interface SystemApi {
  health(): Promise<HealthInfo>;
  info(): Promise<ServerInfo>;
  fsDirs(path?: string): Promise<FsDirsResponse>;
  fsFiles(opts: { cwd: string; workspaceId?: string; q?: string; limit?: number }): Promise<FsFilesResponse>;
}

export function createSystemApi(transport: HttpTransport): SystemApi {
  return {
    health: () => transport.call('GET', '/api/health'),
    info: () => transport.call('GET', '/api/info'),
    fsDirs: (path) => transport.call('GET', `/api/fs/dirs${query({ path })}`),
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
