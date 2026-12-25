import type {
  SessionFilesListData,
  SessionFilesSearchData,
  SessionFilesTextData,
} from '../../contracts/index.ts';
import { enc, type HttpTransport, query } from '../runtime/http-transport.ts';
import { filesListDecoder, filesSearchDecoder, filesTextDecoder } from '../runtime/wire-feature-schemas.ts';
import { apiCall } from './call.ts';

export interface FilesApi {
  sessionFilesList(id: string, opts?: { path?: string; hidden?: boolean }): Promise<SessionFilesListData>;
  sessionFileRead(id: string, path: string): Promise<SessionFilesTextData>;
  sessionFilesSearch(id: string, q: string): Promise<SessionFilesSearchData>;
  sessionFileDownloadUrl(id: string, path: string, attach?: boolean): string;
}

export function createFilesApi(transport: HttpTransport): FilesApi {
  return {
    sessionFilesList: (id, opts = {}) =>
      apiCall(transport, {
        method: 'GET',
        path: `/api/sessions/${enc(id)}/files`,
        query: {
          path: opts.path ?? '',
          hidden: opts.hidden ? '1' : undefined,
        },
        decode: filesListDecoder,
      }),
    sessionFileRead: (id, path) =>
      apiCall(transport, {
        method: 'GET',
        path: `/api/sessions/${enc(id)}/files/read`,
        query: { path },
        decode: filesTextDecoder,
      }),
    sessionFilesSearch: (id, q) =>
      apiCall(transport, {
        method: 'GET',
        path: `/api/sessions/${enc(id)}/files/search`,
        query: { q },
        decode: filesSearchDecoder,
      }),
    sessionFileDownloadUrl: (id, path, attach = false) =>
      transport.tokenizedUrl(
        `/api/sessions/${enc(id)}/files/download${query({
          path,
          download: attach ? '1' : undefined,
        })}`,
      ),
  };
}
