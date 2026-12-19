import type {
  SessionFilesListData,
  SessionFilesSearchData,
  SessionFilesTextData,
} from '../../contracts/index.ts';
import { enc, type HttpTransport, query } from '../runtime/http-transport.ts';

export interface FilesApi {
  sessionFilesList(id: string, opts?: { path?: string; hidden?: boolean }): Promise<SessionFilesListData>;
  sessionFileRead(id: string, path: string): Promise<SessionFilesTextData>;
  sessionFilesSearch(id: string, q: string): Promise<SessionFilesSearchData>;
  sessionFileDownloadUrl(id: string, path: string, attach?: boolean): string;
}

export function createFilesApi(transport: HttpTransport): FilesApi {
  return {
    sessionFilesList: (id, opts = {}) =>
      transport.call(
        'GET',
        `/api/sessions/${enc(id)}/files${query({
          path: opts.path ?? '',
          hidden: opts.hidden ? '1' : undefined,
        })}`,
      ),
    sessionFileRead: (id, path) =>
      transport.call('GET', `/api/sessions/${enc(id)}/files/read${query({ path })}`),
    sessionFilesSearch: (id, q) =>
      transport.call('GET', `/api/sessions/${enc(id)}/files/search${query({ q })}`),
    sessionFileDownloadUrl: (id, path, attach = false) =>
      transport.tokenizedUrl(
        `/api/sessions/${enc(id)}/files/download${query({
          path,
          download: attach ? '1' : undefined,
        })}`,
      ),
  };
}
