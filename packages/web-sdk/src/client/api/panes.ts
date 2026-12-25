import type {
  CreatePaneBody,
  PaneResponse,
  PanesListResponse,
  UpdatePaneBody,
} from '../../contracts/index.ts';
import { enc, type HttpTransport } from '../runtime/http-transport.ts';
import { paneDecoder, panesDecoder } from '../runtime/wire-core-schemas.ts';
import { decodeVoid } from '../runtime/wire-decode.ts';
import { apiCall } from './call.ts';

export interface PaneApi {
  panes(): Promise<PanesListResponse>;
  pane(id: string): Promise<PaneResponse>;
  createPane(body: CreatePaneBody): Promise<PaneResponse>;
  updatePane(id: string, body: UpdatePaneBody): Promise<PaneResponse>;
  deletePane(id: string): Promise<void>;
}

export function createPaneApi(transport: HttpTransport): PaneApi {
  return {
    panes: () => apiCall(transport, { method: 'GET', path: '/api/panes', decode: panesDecoder }),
    pane: (id) => apiCall(transport, { method: 'GET', path: `/api/panes/${enc(id)}`, decode: paneDecoder }),
    createPane: (body) =>
      apiCall(transport, { method: 'POST', path: '/api/panes', body, decode: paneDecoder }),
    updatePane: (id, body) =>
      apiCall(transport, { method: 'PATCH', path: `/api/panes/${enc(id)}`, body, decode: paneDecoder }),
    deletePane: (id) =>
      apiCall(transport, { method: 'DELETE', path: `/api/panes/${enc(id)}`, decode: decodeVoid }),
  };
}
